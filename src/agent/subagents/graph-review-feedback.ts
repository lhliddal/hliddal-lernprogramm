import type { Cluster } from "../../core/contracts/graph.ts";
import type { DerivedGraph } from "../../core/graph.ts";
import { canonicalRelation, chainKey } from "../../core/graph-ledgers.ts";
import type { ReviewSuggestion as Change } from "../../core/graph-review-types.ts";
import { topicId } from "../../core/graph-topics.ts";
import { birthSessionOf } from "../../core/session-clusters.ts";

function affected(op: Change) {
	if (op.kind === "foundation") return op.dependents;
	if ("members" in op) return op.members;
	if ("premises" in op) return [...op.premises, op.conclusion];
	if ("from" in op) return [op.from, "into" in op ? op.into : op.to];
	return [op.id];
}

// Only compare proposals which share an endpoint. Run before validSuggestions:
// that guard intentionally drops competing paths and opposite links.
function conflict(a: Change, b: Change, id: string) {
	if (a.kind === "foundation" && b.kind === "foundation")
		return a.id === b.id && (a.statement !== b.statement || a.name !== b.name);
	if ("members" in a && "members" in b && a.subjectId && b.subjectId && a.subjectId !== b.subjectId) return false;
	if ("members" in a && "members" in b) return a.kind !== b.kind ||
		(a.kind === "group" && b.kind === "group" && topicId(undefined, a.name, a.parent) !== topicId(undefined, b.name, b.parent));
	if ("name" in a && "name" in b && a.kind === b.kind) return a.name !== b.name;
	if (a.kind === "assign" && b.kind === "assign") return a.subject !== b.subject;
	if ("relation" in a && "relation" in b && a.relation === b.relation) {
		const [from, , to] = canonicalRelation(a);
		const [start, , end] = canonicalRelation(b);
		if (a.kind !== b.kind) return from === start && to === end;
		return a.kind === "link" && from === end && to === start;
	}
	if ("premises" in a && "premises" in b) {
		if (a.kind !== b.kind) return chainKey(a.premises, a.conclusion) === chainKey(b.premises, b.conclusion);
		return a.kind === "derive" && a.premises.includes(b.conclusion) && b.premises.includes(a.conclusion);
	}
	if (a.kind === "merge" && b.kind === "merge") return (a.from === id || b.from === id) &&
		(a.from !== b.from || a.into !== b.into || a.combine !== b.combine);
	if (a.kind === "split" && b.kind === "split") return JSON.stringify(a.parts) !== JSON.stringify(b.parts);
	if (a.kind === "hide" || b.kind === "hide" || a.kind === "split" || b.kind === "split") return a.kind !== b.kind;
	return (a.kind === "merge" && a.from === id) || (b.kind === "merge" && b.from === id);
}

export function conflicts(ops: Change[]) {
	const byId = new Map<string, Change[]>();
	const rivals = new Map<Change, Set<Change>>();
	for (const op of ops) for (const id of affected(op)) {
		const others = byId.get(id) ?? [];
		for (const other of others) if (conflict(op, other, id)) {
			for (const [a, b] of [[op, other], [other, op]] as const) {
				if (!rivals.has(a)) rivals.set(a, new Set());
				rivals.get(a)!.add(b);
			}
		}
		others.push(op);
		byId.set(id, others);
	}
	return rivals;
}

// Keep competing alternatives in the same verdict request. A dispute too
// large for one bounded review stays unchanged rather than being split.
export function feedbackBatches(pending: Change[], rivals: ReturnType<typeof conflicts>) {
	const batches: Change[][] = [];
	const seen = new Set<Change>();
	for (const op of pending) {
		if (seen.has(op)) continue;
		const component = new Set([op]);
		for (const current of component) {
			seen.add(current);
			for (const next of rivals.get(current) ?? []) component.add(next);
		}
		if (component.size > 10) continue;
		if (!batches.length || batches.at(-1)!.length + component.size > 10) batches.push([]);
		batches.at(-1)!.push(...component);
	}
	return batches;
}

export function reviewImpact(graph: DerivedGraph, clusters: readonly Cluster[], sourceSubjects: Record<string, string> = {}) {
	const topics = clusters.filter(c => c.topic);
	const byMember = new Map<string, Cluster[]>();
	for (const c of topics) for (const id of c.members) byMember.set(id, [...byMember.get(id) ?? [], c]);
	const byId = new Map(graph.nodes.map(n => [n.id, n]));
	const subject = (id: string) => {
		const node = byId.get(id);
		return byMember.get(id)?.[0]?.subjectId ?? (node && sourceSubjects[birthSessionOf(node) ?? ""]);
	};
	const members = (op: Change) => op.kind === "assign"
		? graph.nodes.filter(n => n.provenance.some(p => p.chatId === op.id)).map(n => n.id) : affected(op);
	function impact(op: Change) {
		if (!("members" in op) && op.kind !== "assign") return;
		const moving = new Set(members(op));
		const touched = new Set(topics.filter(c => (op.kind === "assign" || !op.subjectId || c.subjectId === op.subjectId) && c.members.some(id => moving.has(id))));
		const target = op.kind === "assign" ? op.subject : op.subjectId ?? subject(op.members[0]!);
		for (const c of topics) if (c.subjectId === target && (op.kind === "assign" ||
			(op.kind === "group" && c.label && topicId(target, c.label, c.parent) === topicId(target, op.name, op.parent)))) touched.add(c);
		return [...touched].slice(0, 12).map(c => {
			const remaining = c.members.filter(id => byId.has(id) && !moving.has(id));
			return { subject: c.subjectId, path: [c.parent, c.label].filter(Boolean).join(" › "),
				remaining: remaining.length, examples: remaining.slice(0, 3).map(id => byId.get(id)!.name) };
		});
	}
	return { subject, byMember, members, impact, byId };
}
