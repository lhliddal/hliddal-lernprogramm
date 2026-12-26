import { createHash } from "node:crypto";
import type { Cluster } from "./contracts/graph.ts";
import type { DerivedGraph } from "./graph-ledgers.ts";
import { partId, type ReviewRun } from "./graph-review-types.ts";
import { birthSessionOf, birthSessionPartition } from "./session-clusters.ts";

/** An explicit graph placement leaves the learning chat and original import intact. */
export function applySubjectPlacements(subjects: Record<string, string>, operations: ReviewRun["operations"]) {
	for (const op of operations) {
		if (op.kind !== "assign") continue;
		if (op.subject === null) delete subjects[op.id];
		else subjects[op.id] = op.subject;
	}
}

function normalizedTitle(text = "") {
	return text.normalize().trim().replace(/\s+/gu, " ").toLowerCase();
}

/** Repeated approvals from different chats can extend the same topic. */
export function topicId(subject: string | undefined, name: string, parent?: string): string {
	const path = JSON.stringify([subject, normalizedTitle(parent), normalizedTitle(name)]);
	return "topic_" + createHash("sha256").update(path).digest("hex").slice(0, 20);
}

/** Presentation only. The session index and source links keep their native meaning. */
export function topicPartition(
	graph: DerivedGraph, reviews: readonly ReviewRun[], sourceSubjects: Readonly<Record<string, string>>,
): Cluster[] {
	const subjects = new Map<string, string | undefined>();
	const owner = new Map<string, string>();
	for (const node of graph.nodes) {
		const birth = birthSessionOf(node);
		subjects.set(node.id, birth ? sourceSubjects[birth] : undefined);
		for (const id of node.mergedIds ?? []) owner.set(id, node.id);
	}

	// Resolve against today's surviving nodes and subjects. Last approval
	// wins, even when two earlier group members have since been merged.
	const topics = new Map<string, Cluster>();
	const detached = new Set<string>();
	const assigned = new Map<string, Cluster>();
	const parts = new Map<string, string[]>();
	for (const run of reviews) for (const op of run.operations) {
		if (op.kind === "split" && !subjects.has(op.id)) parts.set(op.id, op.parts.map((_, i) => partId(run.id, op.id, i)));
	}
	for (const run of reviews) for (const op of run.operations) {
		if (op.kind !== "group" && op.kind !== "ungroup") continue;
		for (const member of op.members.flatMap(id => parts.get(id) ?? [id])) {
			const id = owner.get(member) ?? member;
			if (!subjects.has(id)) continue;
			if (op.kind === "ungroup") {
				assigned.delete(id);
				detached.add(id);
				continue;
			}
			detached.delete(id);
			const subjectId = subjects.get(id);
			const key = topicId(subjectId, op.name, op.parent);
			let topic = topics.get(key);
			if (!topic) {
				topic = { id: key, topic: true, label: op.name, members: [] };
				if (subjectId) topic.subjectId = subjectId;
				if (op.parent) topic.parent = op.parent;
				topics.set(key, topic);
			}
			assigned.set(id, topic);
		}
	}

	// Collect votes before placing anyone. Cross-subject links stay visible,
	// but only local neighbours vote when the statement has a subject.
	const neighbours = new Map<string, Set<string>>();
	function consider(id: string, neighbour: string) {
		if (detached.has(id) || assigned.has(id) || !assigned.has(neighbour)) return;
		const subject = subjects.get(id);
		if (subject && subject !== subjects.get(neighbour)) return;
		if (!neighbours.has(id)) neighbours.set(id, new Set());
		neighbours.get(id)!.add(neighbour);
	}
	if (assigned.size) for (const { premises, conclusion } of graph.chains) {
		if (!subjects.has(conclusion) || premises.some(id => !subjects.has(id))) continue;
		for (const premise of premises) {
			consider(premise, conclusion);
			consider(conclusion, premise);
		}
	}
	// Prefer an exact title in the same subject. Ignore empty topics
	// and leave duplicate titles under different parents ambiguous.
	const titles = new Map<string, Cluster | null>();
	const titleKey = (subject: string, name: string) => JSON.stringify([subject, normalizedTitle(name)]);
	for (const topic of new Set(assigned.values())) {
		if (!topic.subjectId || !topic.label) continue;
		const key = titleKey(topic.subjectId, topic.label);
		titles.set(key, titles.has(key) ? null : topic);
	}
	for (const { id, name } of graph.nodes) {
		const subject = subjects.get(id);
		if (!subject || assigned.has(id) || detached.has(id)) continue;
		const match = titles.get(titleKey(subject, name));
		if (match) assigned.set(id, match);
	}

	// A declared special case or application names its base directly. Do
	// not let analogies, opposed concepts or cross-subject links place it.
	const bases = new Map<string, Set<Cluster>>();
	for (const { from, to, relation } of graph.relations ?? []) {
		if (relation !== "Spezialfall von" && relation !== "Anwendung von") continue;
		const base = assigned.get(to);
		if (!base || base.subjectId !== subjects.get(from) || assigned.has(from) || detached.has(from)) continue;
		if (!bases.has(from)) bases.set(from, new Set());
		bases.get(from)!.add(base);
	}
	for (const [id, options] of bases) {
		if (options.size === 1) assigned.set(id, [...options][0]!);
		neighbours.delete(id);
	}

	for (const [id, evidence] of neighbours) {
		if (assigned.has(id) || evidence.size < 2) continue;
		const candidates = new Set([...evidence].map(neighbour => assigned.get(neighbour)!));
		const [topic] = candidates;
		if (candidates.size === 1 && topic && topic.subjectId === subjects.get(id)) assigned.set(id, topic);
	}

	for (const [id, topic] of assigned) topic.members.push(id);
	const regions = [...topics.values()].filter(topic => topic.members.length > 0);
	for (const region of regions) region.members.sort();
	const remaining = graph.nodes.filter(node => !assigned.has(node.id));
	for (const source of birthSessionPartition(remaining)) {
		const subjectId = sourceSubjects[source.id];
		regions.push({ ...source, label: null, ...(subjectId ? { subjectId } : {}) });
	}
	return regions;
}
