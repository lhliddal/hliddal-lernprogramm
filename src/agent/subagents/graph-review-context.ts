import type { Cluster, GraphNode } from "../../core/contracts.ts";
import type { DerivedGraph } from "../../core/graph.ts";
import type { ReviewLevel } from "../../core/graph-review-types.ts";
import { createPropositionCandidateSearch } from "../../core/proposition-candidates.ts";
import { birthSessionOf } from "../../core/session-clusters.ts";

type Batch = { nodes: GraphNode[]; focus: Set<string> };

/** Review complete topics where possible. Context nodes can explain a missing
 * link without losing their own turn in the topic where they belong. */
export function reviewContext(graph: DerivedGraph, clusters: readonly Cluster[], subjects: Map<string, string | undefined>,
	level: ReviewLevel, budget: number) {
	const { nodes, chains, relations = [] } = graph;
	const search = createPropositionCandidateSearch(nodes);
	const byId = new Map(nodes.map(n => [n.id, n]));
	const topics = new Map<string, Cluster>();
	for (const c of clusters) if (c.topic) for (const id of c.members) topics.set(id, c);
	const neighbours = new Map<string, Set<string>>();
	function connect(a: string, b: string) {
		if (!byId.has(a) || !byId.has(b)) return;
		if (!neighbours.has(a)) neighbours.set(a, new Set());
		neighbours.get(a)!.add(b);
	}
	for (const { from, to } of relations) {
		connect(from, to);
		connect(to, from);
	}
	for (const { premises, conclusion } of chains) for (const id of premises) {
		connect(id, conclusion);
		connect(conclusion, id);
	}

	// Components describe actual knowledge links, not topic membership or screen distance.
	const component = new Map<string, number>();
	const sizes: number[] = [];
	for (const { id } of nodes) {
		if (component.has(id)) continue;
		const members = new Set([id]);
		for (const member of members) {
			component.set(member, sizes.length);
			for (const other of neighbours.get(member) ?? []) members.add(other);
		}
		sizes.push(members.size);
	}
	const isolated = (n: GraphNode) => !neighbours.has(n.id);
	const quick = level === "quick";
	const deep = level === "deep";
	const batches: Batch[] = [];
	const cost = new Map(nodes.map(n => [n.id, JSON.stringify([n.id, n.name, n.statement]).length]));
	const limit = quick ? 18 : 40;
	const labels = new Map<string, number>();
	for (const n of nodes) labels.set(n.name, (labels.get(n.name) ?? 0) + 1);
	const priority = (n: GraphNode) => Number(labels.get(n.name)! > 1) + Number(isolated(n)) + Number(!topics.has(n.id));
	const ranked = [...nodes].sort((a, b) => priority(b) - priority(a) || b.createdAt.localeCompare(a.createdAt));
	const path = (c: Cluster) => [c.subjectId, c.parent, c.label].join(" › ");
	const regions = clusters.filter(c => c.topic).sort((a, b) => path(a).localeCompare(path(b)));
	const pending = new Set(quick ? ranked : [
		...regions.flatMap(c => c.members.flatMap(id => byId.get(id) ?? [])), ...ranked,
	]);
	while (pending.size) {
		const group = new Set<GraphNode>();
		let remaining = budget;
		function add(n: GraphNode) {
			if (group.has(n)) return true;
			if (group.size >= limit || cost.get(n.id)! > remaining) return false;
			group.add(n);
			remaining -= cost.get(n.id)!;
			return true;
		}
		for (const seed of pending) {
			const topic = topics.get(seed.id);
			if (topic && !quick) {
				const block = topic.members.map(id => byId.get(id)).filter((n): n is GraphNode => !!n && pending.has(n));
				if (group.size && (group.size + block.length > limit ||
					block.reduce((sum, n) => sum + cost.get(n.id)!, 0) > remaining)) break;
				for (const n of block) {
					if (!add(n)) break;
					pending.delete(n);
				}
				// Bring in new, still unclassified neighbours while their possible
				// destination is being reviewed. Never fragment a second topic.
				for (const n of block) for (const id of neighbours.get(n.id) ?? []) {
					const other = byId.get(id);
					if (other && !topics.has(id) && pending.has(other) && add(other)) pending.delete(other);
				}
			} else {
				if (!add(seed)) break;
				pending.delete(seed);
				const hits = search(seed).map(hit => hit.node).filter(n => n !== seed && pending.has(n));
				const near = [...(neighbours.get(seed.id) ?? [])].flatMap(id => byId.get(id) ?? []);
				for (const n of quick ? [...hits.slice(0, 2), ...near.slice(0, 1)] : [...near, ...hits]) {
					if (!pending.has(n)) continue;
					if (!add(n)) break;
					pending.delete(n);
				}
			}
			if (group.size >= limit) break;
		}
		if (!group.size) throw new Error("Die Aussage ist für die Graphprüfung zu lang.");
		const focus = new Set([...group].map(n => n.id));
		if (!quick) {
			// Reserve room for comparison across topic and source boundaries.
			const extra = deep ? 20 : 10;
			let room = Math.min(budget / 2, 400 * extra);
			function compare(n?: GraphNode) {
				if (!n || group.has(n) || group.size >= focus.size + extra || cost.get(n.id)! > room) return;
				group.add(n);
				room -= cost.get(n.id)!;
			}
			for (const { from, to } of relations) {
				if (focus.has(from)) compare(byId.get(to));
				if (focus.has(to)) compare(byId.get(from));
			}
			const seeds = [...group].filter(n => focus.has(n.id));
			seeds.sort((a, b) => sizes[component.get(a.id)!]! - sizes[component.get(b.id)!]!);
			for (const seed of seeds) {
				if (group.size >= focus.size + extra) break;
				if (!deep && !isolated(seed) && labels.get(seed.name) === 1) continue;
				const hits = search(seed).map(hit => hit.node).filter(n => !focus.has(n.id));
				compare(hits.find(n => n.name === seed.name));
				compare(hits.find(n => component.get(n.id) !== component.get(seed.id)));
				if (deep) compare(hits.find(n => subjects.get(n.id) !== subjects.get(seed.id)) ??
					hits.find(n => birthSessionOf(n) !== birthSessionOf(seed)));
			}
		}
		batches.push({ nodes: [...group], focus });
		if (quick) break;
	}
	return { batches, component, isolated };
}
