import type { GraphEdge } from "@/src/core";

/** Keep each relation or argument intact through filtering, zoom and focus.
 * The last segment points to the conclusion, even for a joint argument. */
export function graphConnections(edges: readonly GraphEdge[], visible: ReadonlySet<string> | null) {
	const inputs = new Map<string, GraphEdge[]>();
	for (const edge of edges) {
		if (!edge.to.startsWith("arg_")) continue;
		const incoming = inputs.get(edge.to) ?? [];
		incoming.push(edge);
		inputs.set(edge.to, incoming);
	}

	const units: GraphEdge[][] = [];
	for (const output of edges) {
		if (output.to.startsWith("arg_")) continue;
		const incoming = inputs.get(output.from);
		if (output.from.startsWith("arg_") && (!incoming || incoming.length < 2)) continue;
		const segments = incoming ? [...incoming, output] : [output];
		if (visible && segments.some(e => !visible.has(e.from) || !visible.has(e.to))) continue;
		units.push(segments);
	}

	function focus(id: string) {
		const members = new Set<string>();
		const selected = new Set<GraphEdge>();
		if (!visible || visible.has(id)) members.add(id);
		for (const unit of units) {
			if (!unit.some(e => e.from === id || e.to === id)) continue;
			for (const edge of unit) {
				members.add(edge.from);
				members.add(edge.to);
				selected.add(edge);
			}
		}
		return { members, edges: selected };
	}

	function project(groups: ReadonlyMap<string, string>) {
		const pairs = new Map<string, { from: string; to: string; count: number }>();
		for (const unit of units) {
			// A map line needs two named anchors. Statements without a
			// group remain accessible in detail and via direct focus.
			const target = groups.get(unit.at(-1)!.to);
			if (!target || unit.some(e => !e.from.startsWith("arg_") && !groups.has(e.from))) continue;
			// Multiple premises in one group count once toward the conclusion.
			const sources = new Set<string>();
			for (const edge of unit) if (!edge.from.startsWith("arg_")) sources.add(groups.get(edge.from)!);
			for (const source of sources) {
				if (source === target) continue;
				const [from, to] = source < target ? [source, target] : [target, source];
				const key = from + "\0" + to;
				const pair = pairs.get(key);
				if (pair) pair.count++;
				else pairs.set(key, { from, to, count: 1 });
			}
		}
		return [...pairs.values()];
	}

	return { units, edges: units.flat(), focus, project };
}
