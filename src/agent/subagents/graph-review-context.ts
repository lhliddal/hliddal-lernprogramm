import type { Cluster, GraphChain, GraphNode, GraphRelation } from "../../core/contracts.ts";
import type { DerivedGraph } from "../../core/graph.ts";
import type { ReviewLevel } from "../../core/graph-review-types.ts";
import { createPropositionCandidateSearch } from "../../core/proposition-candidates.ts";
import { birthSessionOf } from "../../core/session-clusters.ts";

type Argument = Pick<GraphChain, "premises" | "conclusion" | "inferred">;
export type ReviewTask = "knowledge" | "connections" | "structure" | "sources";
type Batch = {
	role: ReviewTask;
	nodes: GraphNode[];
	focus: Set<string>;
	links: (GraphRelation & { number: number })[];
	chains: (Argument & { number: number })[];
};

function batch(role: Batch["role"], nodes: GraphNode[]): Batch {
	return { role, nodes, focus: new Set(nodes.map(n => n.id)), links: [], chains: [] };
}

/** A compact topology for the planner. Topic numbers are local to this summary.
 * Count an argument only once for each contributing topic, even when several
 * premises are from there. The exact premise sets stay in the review batches. */
function topology(regions: Cluster[], graph: DerivedGraph) {
	const owner = new Map<string, number[]>();
	const topics = regions.map((c, i) => {
		for (const id of c.members) owner.set(id, [...(owner.get(id) ?? []), i + 1]);
		return [i + 1, c.subjectTitle ?? c.subjectId, c.parent, c.label, c.members.length];
	});
	const counts = new Map<string, number[]>();
	// Ambiguous topic pairs stay in the exact node-level evidence only.
	function count(a: string, b: string, kind: 2 | 3, seen?: Set<string>) {
		const pairs = (owner.get(a) ?? []).flatMap(from => (owner.get(b) ?? []).map(to => ({ from, to })));
		const matches = pairs.length > 1 ? pairs.filter(p => regions[p.from - 1]!.subjectId === regions[p.to - 1]!.subjectId) : pairs;
		if (matches.length !== 1) return;
		const { from, to } = matches[0]!;
		const key = from + ":" + to;
		if (seen?.has(key)) return;
		seen?.add(key);
		const row = counts.get(key) ?? [from, to, 0, 0];
		row[kind] = row[kind]! + 1;
		counts.set(key, row);
	}
	for (const { premises, conclusion } of graph.chains) {
		const seen = new Set<string>();
		for (const source of premises) count(source, conclusion, 2, seen);
	}
	for (const { from, to } of graph.relations ?? []) count(from, to, 3);
	return { topics, connections: [...counts.values()] };
}

/** Review complete topics where possible. Context nodes can explain a missing
 * link without losing their own turn in the topic where they belong. */
export function reviewContext(graph: DerivedGraph, clusters: readonly Cluster[], subjects: Map<string, string | undefined>,
	level: ReviewLevel, budget: number, tasks?: ReadonlyMap<string, ReviewTask>) {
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
	const planned: Batch[] = [];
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
	if (tasks) for (const n of pending) if (!tasks.has(n.id)) pending.delete(n);
	const role = (n: GraphNode) => tasks?.get(n.id) ?? "knowledge";
	while (pending.size) {
		const group = new Set<GraphNode>();
		const task = role(pending.values().next().value!);
		let remaining = budget;
		function add(n: GraphNode) {
			if (group.has(n)) return true;
			if (role(n) !== task) return false;
			if (group.size >= limit || cost.get(n.id)! > remaining) return false;
			group.add(n);
			remaining -= cost.get(n.id)!;
			return true;
		}
		for (const seed of pending) {
			if (role(seed) !== task) continue;
			const topic = topics.get(seed.id);
			if (topic && !quick) {
				const block = topic.members.map(id => byId.get(id)).filter((n): n is GraphNode => !!n && pending.has(n) && role(n) === task);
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
		planned.push(batch(task, [...group]));
		if (quick) break;
	}

	// Reserve part of the existing comparison space for fresh candidates.
	// An argument belongs to one batch, never to separate premise slices.
	const owners = new Map<string, Batch>();
	const extra = quick ? 0 : deep ? 20 : 10;
	const room = new Map<Batch, number>();
	const edgeRoom = new Map<Batch, number>();
	for (const b of planned) {
		for (const id of b.focus) owners.set(id, b);
		room.set(b, Math.min(budget / 2, 400 * extra));
		edgeRoom.set(b, budget / 2);
	}
	function include(b: Batch, members: GraphNode[]) {
		const add = members.filter(n => !b.nodes.includes(n));
		if (b.nodes.length + add.length > (b.role === "knowledge" ? b.focus.size + extra : limit + extra)) return false;
		const size = add.reduce((sum, n) => sum + cost.get(n.id)!, 0);
		if (size > room.get(b)!) return false;
		room.set(b, room.get(b)! - size);
		b.nodes.push(...add);
		if (overflow.has(b)) for (const n of add) b.focus.add(n.id);
		return true;
	}
	const overflow = new Set<Batch>();
	const comparisons = new Map<Batch, GraphNode[]>();
	for (const b of planned) {
		if (quick) break;
		if (b.role !== "knowledge" && b.role !== "connections") continue;
		if (b.focus.size === nodes.length) continue;
		const candidates = new Set<GraphNode>();
		const seeds = [...b.nodes].sort((a, b) => sizes[component.get(a.id)!]! - sizes[component.get(b.id)!]!);
		for (const seed of seeds) {
			// A neighbour (even an analogy) cannot settle other dependencies.
			// Existing neighbours enter through their complete arguments below.
			const hits = search(seed).map(hit => hit.node).filter(n => !b.focus.has(n.id) && !neighbours.get(seed.id)?.has(n.id));
			const other = hits.find(n => subjects.get(n.id) !== subjects.get(seed.id)) ??
				hits.find(n => birthSessionOf(n) !== birthSessionOf(seed));
			for (const n of [other, hits[0], hits.find(n => n.name === seed.name),
				hits.find(n => component.get(n.id) !== component.get(seed.id))]) if (n) candidates.add(n);
			if (candidates.size >= extra) break;
		}
		const remaining = [...candidates];
		for (const n of remaining.splice(0, deep ? 4 : 2)) include(b, [n]);
		comparisons.set(b, remaining);
	}
	function place(edge: Argument | GraphRelation) {
		const ids = "from" in edge ? [edge.from, edge.to] : [edge.conclusion, ...edge.premises];
		const members = ids.map(id => byId.get(id)!);
		if (!members.every(Boolean)) return; // A scoped review may omit an endpoint.
		const targets = new Set(ids.flatMap(id => owners.get(id) ?? []));
		// Only a knowledge or connection task can adjudicate an argument.
		// Structure tasks may use edges as context without spawning extra reviews.
		const reviewers = [...targets].filter(b => b.role === "knowledge" || b.role === "connections");
		const candidates = reviewers.length ? reviewers : [...targets].filter(b => b.role === "structure");
		if (!candidates.length) return;
		const missing = (b: Batch) => members.filter(n => !b.nodes.includes(n)).length;
		const size = JSON.stringify(edge).length + 16;
		const fits = (b: Batch) => edgeRoom.get(b)! >= size && include(b, members);
		let destination = candidates.sort((a, b) => missing(a) - missing(b)).find(fits);
		if (!destination) {
			if (quick || !reviewers.length) return;
			destination = [...overflow].find(fits);
			if (!destination) {
				destination = batch("connections", members);
				overflow.add(destination);
				room.set(destination, budget - members.reduce((sum, n) => sum + cost.get(n.id)!, 0));
				edgeRoom.set(destination, budget / 2);
			}
		}
		edgeRoom.set(destination, edgeRoom.get(destination)! - size);
		if ("from" in edge) destination.links.push({ ...edge, number: 0 });
		else destination.chains.push({ ...edge, number: 0 });
	}
	for (const { premises, conclusion, inferred } of chains) place({ premises, conclusion, inferred });
	for (const edge of relations) place(edge);
	for (const [b, remaining] of comparisons) {
		for (const n of remaining) {
			if (b.nodes.length >= b.focus.size + extra) break;
			include(b, [n]);
		}
	}
	planned.push(...overflow);
	// A new argument often touches existing nodes. If another section
	// already owns all their arguments there is no second job to run.
	const batches = planned.filter(b => b.role !== "connections" || b.links.length || b.chains.length ||
		b.nodes.some(n => b.focus.has(n.id) && isolated(n)));
	const order = { knowledge: 0, structure: 1, sources: 2, connections: 3 };
	batches.sort((a, b) => order[a.role] - order[b.role]);
	for (const b of batches) {
		let number = 0;
		for (const edge of [...b.links, ...b.chains]) edge.number = ++number;
	}
	return { batches, component, isolated, search, incremental: !!tasks, overview: topology(regions, graph) };
}
