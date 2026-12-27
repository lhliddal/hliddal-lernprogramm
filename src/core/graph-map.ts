import { DEFAULT_RENDER_SETTINGS } from "./render-settings.ts";
import type { Cluster, GraphEdge } from "./contracts/graph.ts";
import { graphHierarchy, type GraphCombo } from "./graph-hierarchy.ts";
import { graphConnections, type GraphUnit } from "./graph-connections.ts";

export type { MapLink } from "./graph-connections.ts";
export type GraphMap = ReturnType<typeof graphMap>;
export type MapNode = GraphMap["nodes"][number];

type MapInput = {
	nodes: readonly { id: string; name: string }[];
	edges: readonly GraphEdge[];
	clusters: readonly Cluster[];
};

/** Direct uses plus diminishing credit for downstream uses. Each conclusion
 * distributes that extra credit across distinct prerequisites. A fixed
 * horizon bounds cycles and keeps scores local as the graph grows. */
function dependencies(units: GraphUnit[], topics: Map<string, string[]>) {
	const uses = new Map<string, Set<string>>();
	const fanIn = new Map<string, number>();
	const candidates: { from: string; to: string; priority: number }[] = [];
	for (const { sources, target, relation, visible } of units) {
		const priority = relation === "Spezialfall von" ? 2 : relation === "Anwendung von" ? 1 : 0;
		if (!priority && relation && relation !== "Voraussetzung für") continue;
		for (const source of sources) {
			const [from, to] = priority ? [target, source] : [source, target];
			if (from === to) continue;
			// Filtering changes which statements can fold together, never their weights.
			if (visible && topics.get(from)?.some(t => topics.get(to)?.includes(t))) {
				candidates.push({ from, to, priority });
			}
			if (uses.get(from)?.has(to)) continue;
			if (!uses.has(from)) uses.set(from, new Set());
			uses.get(from)!.add(to);
			fanIn.set(to, (fanIn.get(to) ?? 0) + 1);
		}
	}

	let scores = new Map<string, number>();
	for (let hop = 0; hop < 5; hop++) {
		const next = new Map<string, number>();
		for (const [id, targets] of uses) {
			let score = targets.size;
			for (const target of targets) score += 0.5 * (scores.get(target) ?? 0) / fanIn.get(target)!;
			next.set(id, score);
		}
		scores = next;
	}
	for (const [id, value] of scores) scores.set(id, value / (value + 3));

	// An explicit general case takes precedence over a frequently used premise.
	const bases = new Map<string, string>();
	const best = new Map(scores);
	for (const { from, to, priority } of candidates) {
		const rank = priority + scores.get(from)!;
		if (rank <= (best.get(to) ?? 0)) continue;
		best.set(to, rank);
		bases.set(to, from);
	}
	return { scores, bases };
}

export function graphMap(input: MapInput, visible: ReadonlySet<string> | null = null) {
	const ids = new Set(input.nodes.map(n => n.id));
	const connections = graphConnections(input.edges, ids, visible);
	const statements = input.nodes.filter(n => !n.id.startsWith("arg_") && (!visible || visible.has(n.id)));
	const statementIds = new Set(statements.map(n => n.id));
	const { combos, membership } = graphHierarchy(input.clusters, statementIds);
	const topics = new Map([...membership].map(([id, paths]) =>
		[id, paths.flatMap(([leaf]) => leaf?.data.kind === "leaf" ? [leaf.id] : [])]));
	const { scores, bases } = dependencies(connections.units, topics);
	const details = new Map<string, string>();
	const contents = new Map<string, string>();
	for (const { from, to, relation } of input.edges) {
		if (!statementIds.has(from) || !statementIds.has(to)) continue;
		if (relation === "Detail von") details.set(from, to);
		if (relation === "Inhalt von") contents.set(from, to);
	}
	// Within a classified subject, only its explicit details can collapse.
	// Keep the distance heuristic for subjects without any classification.
	for (const group of combos) {
		if (group.data.kind !== "subject") continue;
		const members = group.data.members;
		if (members.some(id => details.has(id) || contents.has(id))) {
			for (const id of members) bases.delete(id);
		}
	}
	for (const [child, parent] of bases) {
		if (details.has(parent) || contents.has(parent)) bases.delete(child);
	}
	for (const [child, parent] of [...details, ...contents]) {
		bases.set(child, parent);
		if (!details.has(parent)) bases.delete(parent);
	}
	const nodes = statements.map(({ id, name }) => {
		const paths = membership.get(id) ?? [];
		return { id, paths, parents: paths.flat(), data: { label: name, weight: scores.get(id) ?? 0, ...(details.has(id) && { detail: true }), ...(contents.has(id) && { inline: true }) } };
	});

	// Route external connections through the method. The node inspector
	// still shows the original arguments, including their precise endpoints.
	const roots = new Map(nodes.map(n => {
		const owner = contents.get(n.id) ?? n.id;
		return [n.id, details.get(owner) ?? owner] as const;
	}));
	const edges = connections.project(roots);
	for (const [from, to] of details) edges.push({ from, to, count: 1 });
	// One knowledge step, regardless of how many road segments it uses.
	function focus(selected: ReadonlySet<string>) {
		// A folded point has no visible route to itself.
		const links = edges.filter(e => selected.has(e.from) !== selected.has(e.to));
		const members = new Set(selected);
		for (const { from, to } of links) {
			members.add(from);
			members.add(to);
		}
		return { members, links };
	}
	return { nodes, combos, edges, bases, focus, project: connections.project };
}

/** Resolve screen points in parent-first order, breaking dependency cycles. */
export function prepareSplits<T extends { id: string; parent?: T }>(
	{ nodes, bases }: { nodes: readonly T[]; bases: ReadonlyMap<string, string> },
) {
	const byId = new Map(nodes.map(n => [n.id, n]));
	const ordered = new Set<T>();
	const visiting = new Set<T>();
	function visit(n: T) {
		if (ordered.has(n)) return;
		visiting.add(n);
		const base = bases.get(n.id);
		const parent = base ? byId.get(base) : undefined;
		n.parent = parent && !visiting.has(parent) ? parent : undefined;
		if (n.parent) visit(n.parent);
		ordered.add(n);
		visiting.delete(n);
	}
	for (const n of nodes) visit(n);
	return [...ordered];
}

export function smooth(t: number) {
	return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
}

export const MAP_ZOOM = { min: 0.65, topics: 2, focus: 3.2, statements: 5, detailStart: 7.25, details: 10, max: 128 };
export const SPLIT_OWNER = 0.25;

/** One fit-relative scale per frame. Screen distance controls separation;
 * dependency weight stays independent of zoom, filters and folded mass.
 * Roads show local detail before points and labels reach their full size. */
export function mapScale(zoom: number, settings = DEFAULT_RENDER_SETTINGS) {
	const transition = (at: number) => smooth(0.5 + Math.log(zoom / at) / 0.42);
	const topics = transition(1.3), statements = transition(MAP_ZOOM.focus);
	const local = smooth(Math.log(zoom) / Math.log(6));
	const towardDetails = (start: number) => Math.log(zoom / start) / Math.log(MAP_ZOOM.details / start);
	const pointGrowth = smooth(towardDetails(MAP_ZOOM.statements));
	const progress = towardDetails(MAP_ZOOM.detailStart);
	const detail = smooth(progress);
	const growth = Math.min(zoom - 1, 9) * 0.22;
	const density = 1 / (1 + 3 * settings.labelZoom);
	const labelZoom = zoom * DEFAULT_RENDER_SETTINGS.labelZoom / settings.labelZoom;
	const edgeWidth = settings.edgeWidth;
	const regionOpacity = 0.74 * (settings.regions.edgeAlpha / DEFAULT_RENDER_SETTINGS.regions.edgeAlpha) ** 0.65;
	const mix = smooth((zoom - 1.05) / 2.25);
	return {
		level: Math.round(topics + statements + detail),
		broadRegion: regionOpacity * (0.39 - 0.23 * mix),
		detailRegion: regionOpacity * 0.38 * mix,
		labelGap: 8 + 32 * (1 - density) * (1 - smooth((zoom - 6) / 12)),
		labelOpacity(data: GraphCombo["data"] | MapNode["data"]) {
			if ("members" in data) {
				if (data.labelDepth === undefined) return 0;
				const fade = smooth(statements);
				return data.labelDepth === 0 ? 1 - 0.32 * fade : topics * (1 - 0.15 * fade);
			}
			if (data.inline) return 0;
			if (data.detail) return detail;
			const start = MAP_ZOOM.topics + (1 - data.weight) ** 2 * (5.5 - 3 * density);
			return smooth((labelZoom - start) / 1.3);
		},
		split({ weight, detail: child, inline }: MapNode["data"], distance: number) {
			if (inline) return 0;
			if (child) {
				// Start earlier for well-separated or frequently used details.
				const room = distance / (distance + 100);
				const delay = 0.35 * (1 - room) + 0.15 * (1 - weight);
				return smooth((progress - delay) / 0.5);
			}
			const spacing = 1.6 - 0.9 * weight;
			return smooth((Math.max(distance / spacing, 27 * zoom / MAP_ZOOM.max) - 12) / 15);
		},
		point({ data: { weight, detail: child }, mass, split }: Pick<MapNode, "data"> & { mass: number; split: number }) {
			const size = weight + (1 - weight) * 0.55 * pointGrowth;
			const radius = (1.18 + size * 2.2 + 0.49 * Math.log2(mass) + growth) * Math.sqrt(split) * settings.nodeSize / 2;
			const base = (0.62 + 0.38 * weight) * split;
			const opacity = base + (1 - base) * pointGrowth * smooth((split - SPLIT_OWNER) / 0.5);
			return { radius: child ? radius * 0.78 : radius, opacity, glow: base * 0.28 };
		},
		edgeWidth,
		localOpacity: 0.21 + 0.28 * local,
		road(count: number) {
			if (count === 1) return { width: edgeWidth * (0.8 + 0.2 * local), opacity: 0.14 + 0.28 * local };
			const load = Math.min(1, Math.log2(count / 2) / 3);
			return { width: edgeWidth * (1.65 + 1.5 * load), opacity: 0.49 + 0.21 * load - 0.1 * local };
		},
	};
}
