import { createHash } from "node:crypto";
import { MIN_CLUSTER_SIZE } from "./clusters.ts";
import type { Cluster, GraphNode } from "./contracts/graph.ts";
import type { ChatStore, GraphStore } from "./ports.ts";
import type { DerivedGraph } from "./graph-ledgers.ts";
import { topicParents, type ReviewRun } from "./graph-review-types.ts";
import { latestPlacements } from "./review-structure.ts";
import { birthSessionOf, birthSessionPartition } from "./session-clusters.ts";

/** An explicit graph placement leaves the learning chat and original import intact. */
export function applySubjectPlacements(subjects: Record<string, string>, operations: ReviewRun["operations"]) {
	for (const op of operations) {
		if (op.kind !== "assign") continue;
		if (op.subject === null) delete subjects[op.id];
		else subjects[op.id] = op.subject;
	}
}

export function graphSubjects(
	sourceIds: Iterable<string | null>, reviews: readonly ReviewRun[],
	graphStore: Partial<Pick<GraphStore, "readSources">>, chatStore?: Pick<ChatStore, "getChat">,
) {
	const subjects: Record<string, string> = {};
	for (const source of graphStore.readSources?.() ?? []) {
		if (source.subject) subjects[source.id] = source.subject;
	}
	if (chatStore) for (const id of new Set(sourceIds)) {
		if (!id || id.startsWith("src_")) continue;
		const subject = chatStore.getChat(id)?.hybrid?.subject;
		if (subject) subjects[id] = subject;
	}
	for (const run of reviews) applySubjectPlacements(subjects, run.operations);
	return subjects;
}

function normalizedTitle(text = "") {
	return text.normalize().trim().replace(/\s+/gu, " ").toLowerCase();
}

/** Repeated approvals from different chats can extend the same topic. */
export function topicId(subject: string | undefined, name: string, parent?: string): string {
	const path = JSON.stringify([subject, normalizedTitle(parent), normalizedTitle(name)]);
	return "topic_" + createHash("sha256").update(path).digest("hex").slice(0, 20);
}

export function cleanName(value: unknown) {
	if (typeof value !== "string") return;
	const name = value.trim().replace(/\s+/gu, " ");
	if (name.length <= 80 && /[\p{L}\p{N}]/u.test(name) && !/[<>]|\]\(/u.test(name)) return name;
}

export function topicPath(label: unknown, parent?: unknown) {
	const name = cleanName(label);
	const parents = topicParents(cleanName(parent));
	if (!name || name.includes("›") || (parent !== undefined && !parents.length)) return;
	if (parents.some(part => !cleanName(part) || part.toLowerCase() === name.toLowerCase())) return;
	return { name, ...(parents.length && { parent: parents.join(" › ") }) };
}

export function nodeSubjects(node: GraphNode, sources: Readonly<Record<string, string>>) {
	return [...new Set(node.provenance.map(p => sources[p.chatId]).filter((s): s is string => !!s))].sort();
}

// Resolve placement separately inside each subject. Only the membership is
// projected, never the knowledge graph or its relationships.
function subjectViews(nodes: GraphNode[], reviews: readonly ReviewRun[], sources: Readonly<Record<string, string>>) {
	const views = new Map<string | undefined, GraphNode[]>();
	const original = new Map<string, string | undefined>();
	for (const node of nodes) {
		const birth = sources[birthSessionOf(node) ?? ""];
		original.set(node.id, birth);
		const subjects = nodeSubjects(node, sources);
		for (const subject of subjects.length ? subjects : [undefined]) {
			const points = node.provenance.filter(p => sources[p.chatId] === subject);
			const hints = points.flatMap(p => p.topic ?? []);
			if (birth === subject && node.initialTopic) hints.push(node.initialTopic);
			const distinct = new Map<string, NonNullable<GraphNode["initialTopic"]>>();
			for (const hint of hints) {
				const path = topicPath(hint.name, hint.parent);
				if (path) distinct.set(topicId(subject, path.name, path.parent), path);
			}
			if (!views.has(subject)) views.set(subject, []);
			views.get(subject)!.push({ ...node, provenance: points, initialTopic: distinct.size === 1 ? distinct.values().next().value : undefined });
		}
	}
	return [...views].map(([subject, local]) => ({
		nodes: local,
		placements: latestPlacements(reviews, local, (id, op) => (op.subjectId ?? original.get(id)) === subject),
	}));
}

export function topicSeeds(nodes: GraphNode[], reviews: readonly ReviewRun[], sources: Readonly<Record<string, string>>) {
	return subjectViews(nodes, reviews, sources).flatMap(({ nodes, placements }) =>
		[...localSeeds(nodes, placements, sources).topics.values()]);
}

export function topicPartition(graph: DerivedGraph, reviews: readonly ReviewRun[], sources: Readonly<Record<string, string>>) {
	return subjectViews(graph.nodes, reviews, sources).flatMap(({ nodes, placements }) =>
		localPartition({ ...graph, nodes }, placements, sources));
}

/** Count surviving identities across sources and batches. Keep small paths
 * available to the next extractor before they qualify for the map. */
function localSeeds(nodes: GraphNode[], placements: ReturnType<typeof latestPlacements>, sourceSubjects: Readonly<Record<string, string>>) {
	const subjects = new Map(nodes.map(node => [node.id, sourceSubjects[birthSessionOf(node) ?? ""]]));
	const topics = new Map<string, Cluster>();
	const detached = new Set<string>();
	const reviewed = new Set<string>();
	function add(id: string, path: NonNullable<GraphNode["initialTopic"]>) {
		const subjectId = subjects.get(id);
		const key = topicId(subjectId, path.name, path.parent);
		let topic = topics.get(key);
		if (!topic) {
			topic = { id: key, topic: true, label: path.name, members: [] };
			if (subjectId) topic.subjectId = subjectId;
			if (path.parent) topic.parent = path.parent;
			topics.set(key, topic);
		}
		topic.members.push(id);
		return key;
	}
	for (const [id, op] of placements) {
		if (op.kind === "ungroup") detached.add(id);
		else reviewed.add(add(id, op));
	}
	for (const node of nodes) {
		if (placements.has(node.id) || !subjects.get(node.id) || !node.initialTopic) continue;
		const path = topicPath(node.initialTopic.name, node.initialTopic.parent);
		if (path) add(node.id, path);
	}
	return { subjects, topics, detached, reviewed };
}

function localPartition(
	graph: DerivedGraph, placements: ReturnType<typeof latestPlacements>, sourceSubjects: Readonly<Record<string, string>>,
): Cluster[] {
	const { subjects, topics, detached, reviewed } = localSeeds(graph.nodes, placements, sourceSubjects);
	const assigned = new Map<string, Cluster>();
	for (const topic of topics.values()) {
		if (reviewed.has(topic.id) || topic.members.length >= MIN_CLUSTER_SIZE) {
			for (const id of topic.members) assigned.set(id, topic);
		}
		topic.members = [];
	}

	// Collect votes before placing anyone. Cross-subject links stay visible,
	// but only local neighbours vote when the statement has a subject.
	const neighbours = new Map<string, Set<string>>();
	function consider(id: string, neighbour: string) {
		if (!subjects.has(id) || detached.has(id) || assigned.has(id) || !assigned.has(neighbour)) return;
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
		if (!subjects.has(from) || !base || base.subjectId !== subjects.get(from) || assigned.has(from) || detached.has(from)) continue;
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
