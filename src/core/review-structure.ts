import { isRelatedConcept } from "./contracts/graph.ts";
import type { Cluster, GraphNode, GraphRelation, ExtractedChain } from "./contracts/graph.ts";
import { relationKey, chainKey, type DerivedGraph } from "./graph-ledgers.ts";
import { partId, topicParents, type ReviewOperation, type ReviewRun, type ReviewSuggestion } from "./graph-review-types.ts";

type Placement = Extract<ReviewOperation, { kind: "group" | "ungroup" }>;

function mergedOwners(nodes: readonly GraphNode[]) {
	const owner = new Map<string, string>();
	for (const node of nodes) for (const id of node.mergedIds ?? []) owner.set(id, node.id);
	return owner;
}

/** The map and review policy must agree on which placement survived splits, merges and undo. */
export function latestPlacements(runs: readonly ReviewRun[], nodes?: readonly GraphNode[], accepts?: (id: string, op: Placement) => boolean) {
	const live = nodes && new Set(nodes.map(node => node.id));
	const owner = mergedOwners(nodes ?? []);
	const parts = new Map<string, string[]>();
	for (const run of runs) for (const op of run.operations) {
		if (op.kind === "split" && !live?.has(op.id)) parts.set(op.id, op.parts.map((_, i) => partId(run.id, op.id, i)));
	}
	const placements = new Map<string, Placement>();
	for (const run of runs) for (const op of run.operations) {
		if (op.kind !== "group" && op.kind !== "ungroup") continue;
		for (const member of op.members.flatMap(id => parts.get(id) ?? [id])) {
			const id = owner.get(member) ?? member;
			if ((!live || live.has(id)) && (!accepts || accepts(id, op))) placements.set(id, op);
		}
	}
	return placements;
}

// The whole pre-policy topic hierarchy is editable, including previously
// approved paths. Only new explicit decisions constrain future placement.
export function personalPlacements(runs: readonly ReviewRun[], nodes: readonly GraphNode[], sources: Record<string, string> = {}) {
	const ids = new Set<string>();
	const byId = new Map(nodes.map(n => [n.id, n]));
	const scopes = new Set<string | undefined>([undefined, ...Object.values(sources)]);
	for (const subject of scopes) {
		const latest = latestPlacements(runs, nodes, (id, op) =>
			(op.subjectId ?? sources[byId.get(id)?.provenance[0]?.chatId ?? ""]) === subject);
		for (const [id, op] of latest) {
			if (op.decidedBy !== "manual" && op.decidedBy !== "confirmed") continue;
			ids.add(id);
			if (subject) ids.add(JSON.stringify([id, subject]));
		}
	}
	return ids;
}

export function protectedPlacement(placed: Set<string>, op: Placement) {
	return op.members.some(id => placed.has(op.subjectId ? JSON.stringify([id, op.subjectId]) : id));
}

/** Resolve reviewed decisions against the same identities as the map.
 * A later merge can otherwise bring back a removed link via an alias. */
export function connectionDecisions(runs: readonly ReviewRun[], nodes: readonly GraphNode[]) {
	const owners = mergedOwners(nodes);
	const resolve = (id: string) => owners.get(id) ?? id;
	function key(op: GraphRelation | ExtractedChain) {
		if ("premises" in op) return chainKey([...new Set(op.premises.map(resolve))], resolve(op.conclusion));
		return relationKey({ from: resolve(op.from), relation: op.relation, to: resolve(op.to) });
	}
	const protectedKeys = new Set<string>();
	const removed = new Set<string>();
	for (const run of runs) for (const op of run.operations) {
		if (!("relation" in op || "premises" in op)) continue;
		// A renamed relation must not resurrect a previously rejected link.
		const keys = [key(op)];
		if ("relation" in op && isRelatedConcept(op.relation) && op.relation !== "Verwandt mit") {
			keys.push(key({ from: op.from, to: op.to, relation: "Verwandt mit" }));
		}
		for (const id of keys) {
			if (op.decidedBy !== "automatic") protectedKeys.add(id);
			if (op.kind === "unlink" || op.kind === "remove") removed.add(id);
			else removed.delete(id);
		}
	}
	return { resolve, key, protectedKeys, removed };
}

/** An unattended review may revisit automatic edits, not reverse accepted decisions. */
export function preserveReviewedConnections(runs: readonly ReviewRun[], graph: DerivedGraph, suggestions: readonly ReviewSuggestion[]) {
	const { key, protectedKeys } = connectionDecisions(runs, graph.nodes);
	return suggestions.filter(op => !("relation" in op || "premises" in op) || !protectedKeys.has(key(op)));
}

/** Replace the outer heading only. Keep the existing subtopics and any deeper structure. */
export function reparentTopics(topics: readonly Cluster[], parent: string, reason: string): ReviewSuggestion[] {
	const root = parent.trim();
	if (!root || root.includes("›") || new Set(topics.map(topic => topic.subjectId)).size > 1) return [];
	const moves: ReviewSuggestion[] = [];
	const targets = new Set<string>();
	for (const topic of topics) {
		if (!topic.topic || !topic.label) return [];
		const path = [root, ...topicParents(topic.parent).slice(1)];
		const target = [...path, topic.label].map(text => text.normalize().trim().replace(/\s+/gu, " ").toLowerCase());
		const key = target.join(" › ");
		if (new Set(target).size !== target.length || targets.has(key)) return [];
		targets.add(key);
		const members = topic.members.filter(id => !id.startsWith("arg_"));
		if (members.length && path.join(" › ") !== topic.parent) {
			moves.push({ kind: "group", ...(topic.subjectId && { subjectId: topic.subjectId }), name: topic.label, parent: path.join(" › "), members, reason });
		}
	}
	return moves;
}
