import { isRelatedConcept, type GraphEdge } from "./contracts/graph.ts";

export type MapLink = { from: string; to: string; count: number; related?: number };
export type GraphUnit = {
	sources: string[];
	target: string;
	related?: boolean;
	visible: boolean;
};

const pairKey = (a: string, b: string) => a < b ? a + "\0" + b : b + "\0" + a;

/** One learning connection per pair. Keep joint premises intact for filtering
 * and the inspector. The source ledgers and native arguments stay untouched. */
export function learningConnections(edges: readonly GraphEdge[], chains: GraphUnit[]) {
	const units = [...chains];
	const dependencies = new Set<string>();
	const reasons = new Map<string, GraphEdge[]>();
	const related = new Map<string, GraphUnit>();
	for (const { sources, target, visible } of chains) {
		if (visible) for (const id of sources) dependencies.add(pairKey(id, target));
	}
	for (const edge of edges) {
		const { from, to, relation } = edge;
		if (!relation || relation === "Detail von" || relation === "Inhalt von") continue;
		const key = pairKey(from, to);
		if (edge.reason || edge.inferred) {
			const evidence = reasons.get(key) ?? [];
			evidence.push(edge);
			reasons.set(key, evidence);
		}
		if (!isRelatedConcept(relation)) {
			units.push({ sources: [from], target: to, visible: true });
			dependencies.add(key);
		} else {
			// A historical application or special case alone doesn't prove necessity.
			related.set(key, { sources: [from], target: to, related: true, visible: true });
		}
	}
	for (const [key, unit] of related) if (!dependencies.has(key)) units.push(unit);
	return { units, evidence: (a: string, b: string) => reasons.get(pairKey(a, b)) ?? [] };
}

/** Recover whole arguments before filtering. Keep dependency scores stable
 * across filters and project only complete evidence onto the map. */
export function graphConnections(edges: readonly GraphEdge[], ids: ReadonlySet<string>, visible: ReadonlySet<string> | null = null) {
	const inputs = new Map<string, string[]>();
	for (const { from, to } of edges) {
		if (!to.startsWith("arg_")) continue;
		const incoming = inputs.get(to) ?? [];
		incoming.push(from);
		inputs.set(to, incoming);
	}

	const chains: GraphUnit[] = [];
	for (const { from, to, relation } of edges) {
		if (relation || to.startsWith("arg_")) continue;
		const incoming = inputs.get(from);
		if (from.startsWith("arg_") && (!incoming || incoming.length < 2)) continue;
		const sources = incoming ?? [from];
		if (!ids.has(from) || !ids.has(to) || !sources.every(id => ids.has(id))) continue;
		const shown = !visible || (visible.has(from) && visible.has(to) && sources.every(id => visible.has(id)));
		chains.push({ sources, target: to, visible: shown });
	}
	const { units } = learningConnections(edges.filter(e => ids.has(e.from) && ids.has(e.to)), chains);
	if (visible) for (const unit of units) {
		unit.visible &&= visible.has(unit.target) && unit.sources.every(id => visible.has(id));
	}

	function project(groups: ReadonlyMap<string, string>) {
		const pairs = new Map<string, MapLink>();
		const seen = new Set<string>();
		for (const unit of units) {
			if (!unit.visible) continue;
			const target = groups.get(unit.target);
			if (!target || !unit.sources.every(id => groups.has(id))) continue;
			const sources = new Set<string>();
			for (const id of unit.sources) {
				const key = id + "\0" + unit.target;
				if (seen.has(key)) continue;
				seen.add(key);
				sources.add(groups.get(id)!);
			}
			for (const source of sources) {
				if (source === target) continue;
				const [from, to] = source < target ? [source, target] : [target, source];
				const key = pairKey(from, to);
				const pair = pairs.get(key) ?? { from, to, count: 0 };
				pair.count++;
				if (unit.related) pair.related = (pair.related ?? 0) + 1;
				pairs.set(key, pair);
			}
		}
		return [...pairs.values()];
	}

	return { units, project };
}
