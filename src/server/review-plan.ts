import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "../../config.ts";
import { MIN_CLUSTER_SIZE } from "../core/clusters.ts";
import type { Cluster } from "../core/contracts.ts";
import type { DerivedGraph } from "../core/graph.ts";
import type { ReviewRun } from "../core/graph-review-types.ts";
import { nodeSubjects } from "../core/graph-topics.ts";
import { graphStore } from "../store/graph.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import type { ReviewTask } from "../agent/subagents/graph-review-context.ts";

// A completed review is not an edit. Keep its input fingerprints separate
// from undo history, without persisting statements or source passages.
const file = join(PATHS.graph, "review-baseline.json");
type Input = { graph: DerivedGraph; clusters: readonly Cluster[]; sourceSubjects?: Record<string, string> };
type Stamp = Record<ReviewTask, string>;
function digest(value: unknown) {
	return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
}

function snapshot({ graph, clusters, sourceSubjects }: Input) {
	const imports = new Map(graphStore.readSources().map(s => [s.id, s.importedAt]));
	const paths = new Map<string, string[]>();
	for (const c of clusters) if (c.topic) {
		// Crossing the minimum affects the remaining members too. Ordinary
		// growth in a healthy topic need not reopen all its statements.
		const small = c.members.filter(id => !id.startsWith("arg_")).length < MIN_CLUSTER_SIZE;
		const path = digest([c.subjectId, c.subjectTitle, c.parent, c.label, small]);
		for (const id of c.members) paths.set(id, [...(paths.get(id) ?? []), path]);
	}
	const edges = new Map(graph.nodes.map(n => [n.id, [] as string[]]));
	for (const { premises, conclusion, inferred } of graph.chains) {
		const key = digest([[...premises].sort(), conclusion, inferred]);
		for (const id of [...premises, conclusion]) edges.get(id)?.push(key);
	}
	for (const { from, to, relation } of graph.relations ?? []) {
		const key = digest([from, to, relation]);
		edges.get(from)?.push(key);
		edges.get(to)?.push(key);
	}
	return new Map(graph.nodes.map(n => {
		const subjects = nodeSubjects(n, sourceSubjects ?? {});
		const topics = paths.get(n.id)?.sort();
		return [n.id, {
			knowledge: digest([n.name, n.statement, n.aliases, n.mergedIds]),
			structure: digest(subjects.length > 1 ? [subjects, topics] : [subjects[0], topics?.[0]]),
			connections: digest(edges.get(n.id)!.sort()),
			sources: digest(n.provenance.map(p => [p.chatId, p.messageId, imports.get(p.chatId)])),
		}];
	}));
}

export function recordReview(input: Input) {
	writeFileAtomicSync(file, JSON.stringify([...snapshot(input)]), { mode: 0o600 });
}

export function reviewTasks(input: Input, runs: ReviewRun[]) {
	let previous: Map<string, Stamp> | undefined;
	try { previous = new Map(JSON.parse(readFileSync(file, "utf8"))); }
	catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
	// Prior versions only recorded runs with edits. Use their existing
	// timestamp once, never assume that all historical nodes changed today.
	const cutoff = !previous && runs.findLast(r => !r.chat && r.level !== "quick")?.createdAt;
	const tasks = new Map<string, ReviewTask>();
	const current = snapshot(input);
	for (const node of input.graph.nodes) {
		const id = node.id;
		if (cutoff && Date.parse(node.createdAt) <= Date.parse(cutoff)) continue;
		const before = previous?.get(id);
		const now = current.get(id)!;
		if (!before) {
			tasks.set(id, "knowledge");
			continue;
		}
		const changes = (Object.keys(now) as ReviewTask[]).filter(key => before[key] !== now[key]);
		// Multiple concerns share the full statement review and its context.
		if (changes.length) tasks.set(id, changes.length > 1 ? "knowledge" : changes[0]!);
	}
	if (cutoff) for (const chain of input.graph.chains) if (chain.createdAt > cutoff) {
		for (const id of [...chain.premises, chain.conclusion]) if (!tasks.has(id)) tasks.set(id, "connections");
	}
	return tasks;
}
