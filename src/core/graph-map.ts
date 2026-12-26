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
function dependencies(units: GraphUnit[], topics: Map<string, string>) {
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
			if (visible && topics.has(from) && topics.get(from) === topics.get(to)) {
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
	const byId = new Map(combos.map(c => [c.id, c]));
	const topics = new Map([...membership].filter(([, id]) => byId.get(id)?.data.kind === "leaf"));
	const { scores, bases } = dependencies(connections.units, topics);
	const nodes = statements.map(({ id, name }) => {
		const combo = membership.get(id);
		const parents: GraphCombo[] = [];
		for (let p = combo ? byId.get(combo) : undefined; p; p = p.combo ? byId.get(p.combo) : undefined) {
			parents.push(p);
		}
		return { id, combo, parents, data: { label: name, weight: scores.get(id) ?? 0 } };
	});

	const edges = connections.project(new Map(nodes.map(n => [n.id, n.id])));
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

/** Zoom changes which names are legible, never the underlying hierarchy. */
export function labelOpacity(data: GraphCombo["data"] | { weight: number }, level: number, density: number, z: number) {
	if ("members" in data) {
		if (data.labelDepth === undefined) return 0;
		if (data.labelDepth === 0) return 1 - 0.32 * smooth(level - 1);
		return Math.min(1, level) * (1 - 0.15 * smooth(level - 1));
	}
	const start = 2 + (1 - data.weight) ** 2 * (5.5 - 3 * density);
	return smooth((z - start) / 1.3);
}
