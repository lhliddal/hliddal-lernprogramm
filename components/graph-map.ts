import { graphHierarchy, type Cluster, type GraphEdge } from "@/src/core";
import { graphConnections } from "./graph-connections.ts";

type MapInput = {
	nodes: readonly { id: string; name: string }[];
	edges: readonly GraphEdge[];
	clusters: readonly Cluster[];
};
type MapEdge = {
	id: string;
	source: string;
	target: string;
	data: {
		depth: number;
		last?: number;
		count: number;
		edge?: GraphEdge;
		crossTopic?: boolean;
		relation?: GraphEdge["relation"];
		inferred?: true;
	};
};
type Emphasis = { opacity: number; label: number };
export type GraphMap = ReturnType<typeof graphMap>;
export type GraphFrame = ReturnType<GraphMap["frame"]>;

/** Direct uses plus diminishing credit for downstream uses. Each conclusion
 * distributes that extra credit across its distinct prerequisites. A fixed
 * horizon bounds cycles and keeps scores local as the graph grows. */
function dependencyWeights(units: GraphEdge[][]) {
	const uses = new Map<string, Set<string>>();
	const fanIn = new Map<string, number>();
	function link(from: string, to: string) {
		if (from === to || uses.get(from)?.has(to)) return;
		if (!uses.has(from)) uses.set(from, new Set());
		uses.get(from)!.add(to);
		fanIn.set(to, (fanIn.get(to) ?? 0) + 1);
	}
	for (const unit of units) {
		const { from, to, relation } = unit.at(-1)!;
		if (relation === "Anwendung von" || relation === "Spezialfall von") link(to, from);
		else if (!relation || relation === "Voraussetzung für") {
			for (const edge of unit) if (!edge.from.startsWith("arg_")) link(edge.from, to);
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
	// A fixed scale keeps an unrelated import from resizing the whole map.
	for (const [id, value] of scores) scores.set(id, value / (value + 3));
	return scores;
}

function fade(t: number) {
	return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
}

function levelOpacity(level: number, first: number, last = first) {
	return fade(1 + level - first) * fade(1 + last - level);
}

/** G6 owns positions and camera. Zoom and focus only change presentation,
 * never collapse a combo, reparent a statement or rerun the layout. */
export function graphMap(input: MapInput, visible: ReadonlySet<string> | null = null) {
	const ids = new Set(input.nodes.filter(n => !visible || visible.has(n.id)).map(n => n.id));
	const connections = graphConnections(input.edges, ids);
	const full = ids.size === input.nodes.length ? connections : graphConnections(input.edges, null);
	const weights = dependencyWeights(full.units);
	const { combos, membership, layers } = graphHierarchy(input.clusters, ids);
	const hues = new Map(combos.map(c => [c.id, c.data.hue]));
	const targets = new Map(connections.edges.filter(e => e.from.startsWith("arg_")).map(e => [e.from, e.to]));
	const nodes = input.nodes.filter(n => ids.has(n.id) && (!n.id.startsWith("arg_") || targets.has(n.id))).map(({ id, name }) => {
		const junction = targets.has(id);
		const combo = membership.get(targets.get(id) ?? id);
		return { id, combo, data: { label: junction ? "" : name, hue: combo ? hues.get(combo) : undefined, weight: weights.get(id) ?? 0, junction } };
	});

	const edges: MapEdge[] = connections.units.flatMap(unit => {
		// All segments share the argument's emphasis, even when only one
		// premise lives outside the conclusion's topic.
		const groups = new Set(unit.map(edge => membership.get(edge.from)));
		groups.add(membership.get(unit.at(-1)!.to));
		groups.delete(undefined);
		const crossTopic = groups.size > 1;
		return unit.map(edge => ({
			id: JSON.stringify([edge.from, edge.to, edge.relation]),
			source: edge.from, target: edge.to,
			data: { depth: -1, count: 1, edge, crossTopic, relation: edge.relation, inferred: edge.inferred },
		}));
	});
	// If neither branch splits, retain one continuous line through the zoom.
	const pairs = new Map<string, MapEdge>();
	for (const [depth, groups] of layers.entries()) {
		for (const { from, to, count } of connections.project(groups)) {
			const id = JSON.stringify([from, to]);
			const existing = pairs.get(id);
			if (existing) existing.data.last = depth;
			else pairs.set(id, { id, source: from, target: to, data: { depth, count } });
		}
	}
	for (const pair of pairs.values()) edges.push(pair);
	const depth = layers.length;
	const statementCount = nodes.length - targets.size;
	const start = layers.findIndex(layer => layer.size < statementCount || new Set(layer.values()).size > 1);
	const first = start === -1 ? depth : start;
	const parents = new Set(combos.map(c => c.combo));

	/** Scale relative to fit. Begin at the first informative split. The final
	 * approach reveals foundations first, then the remaining statements. */
	function frame(scale: number, focus?: string | null, labelZoom = 0.5) {
		const step = Math.min(Math.log(1.65), Math.log(8) / Math.max(1, depth - first));
		const zoom = first + Math.log(scale) / step;
		const level = Math.min(depth, Math.max(first, zoom));
		const labelLevel = Math.min(depth, zoom + Math.log(labelZoom / 0.5) / step);
		const detail = fade(1 + level - depth);
		const selection = focus && ids.has(focus) ? connections.focus(focus) : null;
		const members = selection?.members ?? new Set<string>();
		const statements = new Map<string, Emphasis>();
		for (const { id, data: { weight, junction } } of nodes) {
			const active = members.has(id);
			const base = 0.38 + 0.42 * weight;
			const opacity = active ? 1 : (base + (1 - base) * detail) * (selection ? 0.35 : 1);
			const label = active ? 1 : fade(1 + (labelLevel - depth + 1.5 * weight ** 2) / 0.55) * (selection ? 0.25 : 1);
			statements.set(id, { opacity: junction ? 0 : opacity, label: junction ? 0 : label });
		}
		const headings = new Map<string, Emphasis>();
		for (const { id, data } of combos) {
			const last = parents.has(id) ? data.depth : depth - 1;
			const active = levelOpacity(level, data.depth, last);
			// Keep ancestors as faint orientation points at their original anchors.
			const context = level > last ? 0.3 / Math.max(1, level - last) : 0;
			headings.set(id, { opacity: active, label: (active + (1 - active) * context) * (selection ? 0.5 : 1) });
		}
		const lines = new Map<string, number>();
		for (const { id, data } of edges) {
			const opacity = selection ? (data.edge && selection.edges.has(data.edge) ? 1 : 0)
				: data.edge ? detail : levelOpacity(level, data.depth, data.last);
			lines.set(id, opacity);
		}
		return { level, nodes: statements, combos: headings, edges: lines, members };
	}

	return { nodes, combos, edges, depth, frame };
}
