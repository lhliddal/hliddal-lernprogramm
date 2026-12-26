import type { Cluster, GraphNode } from "./contracts/graph.ts";
import { partId, topicParents, type PlacementOrigin, type ReviewOperation, type ReviewRun, type ReviewSuggestion } from "./graph-review-types.ts";

type Placement = Extract<ReviewOperation, { kind: "group" | "ungroup" }>;

/** The map and review policy must agree on which placement survived splits, merges and undo. */
export function latestPlacements(runs: readonly ReviewRun[], nodes?: readonly GraphNode[]) {
	const live = nodes && new Set(nodes.map(node => node.id));
	const owner = new Map<string, string>();
	for (const node of nodes ?? []) for (const id of node.mergedIds ?? []) owner.set(id, node.id);
	const parts = new Map<string, string[]>();
	for (const run of runs) for (const op of run.operations) {
		if (op.kind === "split" && !live?.has(op.id)) parts.set(op.id, op.parts.map((_, i) => partId(run.id, op.id, i)));
	}
	const placements = new Map<string, Placement>();
	for (const run of runs) for (const op of run.operations) {
		if (op.kind !== "group" && op.kind !== "ungroup") continue;
		for (const member of op.members.flatMap(id => parts.get(id) ?? [id])) {
			const id = owner.get(member) ?? member;
			if (!live || live.has(id)) placements.set(id, op);
		}
	}
	return placements;
}

export function placementOrigins(runs: readonly ReviewRun[], nodes?: readonly GraphNode[]) {
	const origins = new Map<string, PlacementOrigin | "legacy">();
	for (const [id, op] of latestPlacements(runs, nodes)) origins.set(id, op.origin ?? "legacy");
	return origins;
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
			moves.push({ kind: "group", name: topic.label, parent: path.join(" › "), members, reason });
		}
	}
	return moves;
}
