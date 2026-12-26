import type { GraphEdge } from "./contracts/graph.ts";

export type MapLink = { from: string; to: string; count: number };
export type GraphUnit = {
	sources: string[];
	target: string;
	relation?: GraphEdge["relation"];
	visible: boolean;
};

/** Recover whole arguments before filtering. Keep their direction for
 * dependency weights and project only complete evidence onto the map. */
export function graphConnections(edges: readonly GraphEdge[], ids: ReadonlySet<string>, visible: ReadonlySet<string> | null = null) {
	const inputs = new Map<string, string[]>();
	for (const { from, to } of edges) {
		if (!to.startsWith("arg_")) continue;
		const incoming = inputs.get(to) ?? [];
		incoming.push(from);
		inputs.set(to, incoming);
	}

	const units: GraphUnit[] = [];
	for (const { from, to, relation } of edges) {
		if (to.startsWith("arg_")) continue;
		const incoming = inputs.get(from);
		if (from.startsWith("arg_") && (!incoming || incoming.length < 2)) continue;
		const sources = incoming ?? [from];
		if (!ids.has(from) || !ids.has(to) || !sources.every(id => ids.has(id))) continue;
		const shown = !visible || (visible.has(from) && visible.has(to) && sources.every(id => visible.has(id)));
		units.push({ sources, target: to, relation, visible: shown });
	}

	function project(groups: ReadonlyMap<string, string>) {
		const pairs = new Map<string, MapLink>();
		for (const unit of units) {
			if (!unit.visible) continue;
			const target = groups.get(unit.target);
			if (!target || !unit.sources.every(id => groups.has(id))) continue;
			// Multiple premises in one group count once toward the conclusion.
			const sources = new Set(unit.sources.map(id => groups.get(id)!));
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

	return { units, project };
}
