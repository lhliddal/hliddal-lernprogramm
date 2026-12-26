import { createHash } from "node:crypto";
import { MIN_CLUSTER_SIZE } from "./clusters.ts";
import type { Cluster, GraphChain } from "./contracts/graph.ts";
import { getGraph, simplifyChains, type DerivedGraph } from "./graph-ledgers.ts";
import { topicId } from "./graph-topics.ts";
import { birthSessionOf } from "./session-clusters.ts";
import type { ReviewOperation, ReviewRun, ReviewSuggestion } from "./graph-review-types.ts";

/** Based on the approved ids, even if a later review merges one of them. */
export function inferredChainId(runId: string, operation: Extract<ReviewOperation, { kind: "derive" }>): string {
	const key = JSON.stringify([runId, [...operation.premises].sort(), operation.conclusion]);
	return "arg_" + createHash("sha256").update(key).digest("hex").slice(0, 20);
}

/** Use the same guards for preview, application and replay against newer source data. */
function reviewState(graph: DerivedGraph) {
	const ids = new Set(graph.nodes.map(node => node.id));
	const redirects = new Map<string, string>();
	const resolve = (id: string) => {
		while (redirects.has(id)) id = redirects.get(id)!;
		return id;
	};
	let chains = [...graph.chains];
	const outgoing = new Map<string, GraphChain[]>();
	function index(chain: GraphChain) {
		for (const premise of chain.premises) {
			const list = outgoing.get(premise);
			if (list) list.push(chain);
			else outgoing.set(premise, [chain]);
		}
	}
	chains.forEach(index);

	// Any path matters for cycle detection. A proof, however, requires ALL
	// premises of each intermediate step, including the final one.
	function reaches(start: string[], targets: string[], mode: "path" | "proof") {
		const seen = new Set(start);
		for (const id of seen) {
			for (const { premises, conclusion } of outgoing.get(id) ?? []) {
				if (seen.has(conclusion)) continue;
				if (mode === "proof" && !premises.every(p => seen.has(p))) continue;
				if (targets.includes(conclusion)) return true;
				seen.add(conclusion);
			}
		}
		return false;
	}

	function apply(op: Extract<ReviewOperation, { kind: "merge" | "derive" }>, run: Pick<ReviewRun, "id" | "createdAt">): boolean {
		if (op?.kind === "merge") {
			const { from, into } = op;
			if (!ids.has(from) || !ids.has(into) || from === into) return false;
			if (reaches([from], [into], "path") || reaches([into], [from], "path")) return false;
			// A merge cannot silently turn a reviewed joint inference into a
			// claim that one of those premises suffices on its own.
			if (outgoing.get(from)?.some(c => c.inferred && c.premises.includes(into))) return false;
			ids.delete(from);
			redirects.set(from, into);
			outgoing.clear();
			chains = chains.map(chain => {
				if (chain.conclusion === from) return { ...chain, conclusion: into };
				if (!chain.premises.includes(from)) return chain;
				return { ...chain, premises: [...new Set(chain.premises.map(resolve))] };
			});
			chains.forEach(index);
			return true;
		}
		if (op?.kind !== "derive" || !Array.isArray(op.premises) || !op.premises.length) return false;
		const premises = op.premises.map(resolve);
		if (new Set(premises).size !== premises.length) return false;
		const conclusion = resolve(op.conclusion);
		if (!ids.has(conclusion) || premises.some(p => !ids.has(p) || p === conclusion)) return false;
		if (reaches([conclusion], premises, "path") || reaches(premises, [conclusion], "proof")) return false;
		const chain: GraphChain = {
			id: inferredChainId(run.id, op), premises, conclusion,
			createdAt: run.createdAt, inferred: true, provenance: [],
		};
		chains.push(chain);
		index(chain);
		return true;
	}

	function project(): DerivedGraph {
		if (!redirects.size) return { nodes: graph.nodes, chains };
		// Native union keeps the first statement and source id. Place retained
		// nodes and original arguments first, then fold in their duplicates.
		const retained = graph.nodes.filter(node => ids.has(node.id));
		const aliases = graph.nodes.filter(node => !ids.has(node.id)).map(node => ({ ...node, id: resolve(node.id) }));
		const merged = getGraph({ readNodes: () => retained.concat(aliases), readChains: () => chains });
		const byId = new Map(merged.nodes.map(node => [node.id, node]));
		for (const node of graph.nodes) {
			if (ids.has(node.id)) continue;
			const target = byId.get(resolve(node.id))!;
			target.mergedIds = [...(target.mergedIds ?? []), node.id, ...(node.mergedIds ?? [])];
		}
		// Inferred links must never suppress a source-backed argument.
		const originals = simplifyChains(merged.chains.filter(chain => !chain.inferred));
		return { nodes: merged.nodes, chains: originals.concat(merged.chains.filter(chain => chain.inferred)) };
	}
	return { apply, project, ids };
}

export function projectReviews(graph: DerivedGraph, runs: readonly ReviewRun[]): DerivedGraph {
	if (!runs.length) return graph;
	const state = reviewState(graph);
	const names = new Map<string, string>();
	for (const run of runs) for (const op of run.operations) {
		if (op.kind === "rename") names.set(op.id, op.name);
		else if (op.kind === "merge" || op.kind === "derive") state.apply(op, run);
	}
	const projected = state.project();
	if (!names.size) return projected;
	// Keep the original term searchable. The raw names and aliases used by
	// the extraction pipeline stay exactly as they were.
	const nodes = projected.nodes.map(node => {
		const name = names.get(node.id);
		if (!name || name === node.name) return node;
		return { ...node, name, aliases: [...new Set([...node.aliases, node.name])] };
	});
	return { nodes, chains: projected.chains };
}

function cleanName(value: unknown) {
	if (typeof value !== "string") return;
	const name = value.trim().replace(/\s+/gu, " ");
	if (name.length <= 80 && /[\p{L}\p{N}]/u.test(name) && !/[<>]|\]\(/u.test(name)) return name;
}

export function validSuggestions(
	graph: DerivedGraph, suggestions: readonly ReviewSuggestion[], clusters: readonly Cluster[] = [],
	sourceSubjects: Readonly<Record<string, string>> = {},
): ReviewSuggestion[] {
	const state = reviewState(graph);
	const accepted: ReviewSuggestion[] = [];
	const labels = new Map(graph.nodes.map(n => [n.id, n.name]));
	const regions = new Map(clusters.map(c => [c.id, c]));
	const subjects = new Map(graph.nodes.map(n => [n.id, sourceSubjects[birthSessionOf(n) ?? ""]]));
	const groups = new Map<string, Extract<ReviewSuggestion, { kind: "group" }>>();
	const target = new Map<string, string | null>();
	const seen = new Set<string>();
	// Resolve identities first. A removed node must not rename its survivor.
	const ordered = [...suggestions].sort((a, b) => Number(b?.kind === "merge") - Number(a?.kind === "merge"));
	for (const op of ordered) {
		if (typeof op?.reason !== "string" || !op.reason.trim()) continue;
		const reason = op.reason.trim();
		if (op.kind === "group") {
			const name = cleanName(op.name);
			const parent = cleanName(op.parent);
			if (!name || (op.parent !== undefined && !parent) || parent?.toLowerCase() === name.toLowerCase()) continue;
			if (!Array.isArray(op.members) || !op.members.length) continue;
			const subject = subjects.get(op.members[0]!);
			if (op.members.some(id => !labels.has(id) || subjects.get(id) !== subject)) continue;
			const id = topicId(subject, name, parent);
			// A topic can span batches. Combine the proposed changes into one
			// decision and leave conflicting assignments open.
			if (!groups.has(id)) groups.set(id, { kind: "group", name, ...(parent && { parent }), members: [], reason });
			for (const member of op.members) {
				if (!state.ids.has(member)) continue;
				target.set(member, target.has(member) && target.get(member) !== id ? null : id);
			}
			continue;
		}
		if (op.kind === "rename" || op.kind === "title") {
			const key = op.kind + ":" + op.id;
			const name = cleanName(op.name);
			if (seen.has(key) || !name) continue;
			if (op.kind === "rename") {
				if (!state.ids.has(op.id) || labels.get(op.id) === name) continue;
			} else {
				const region = regions.get(op.id);
				if (!region || region.topic || region.label === name || region.subjectTitle === name) continue;
			}
			seen.add(key);
			accepted.push({ kind: op.kind, id: op.id, name, reason });
			continue;
		}
		if (!state.apply(op, { id: "preview", createdAt: "" })) continue;
		accepted.push(op.kind === "merge"
			? { kind: op.kind, from: op.from, into: op.into, reason }
			: { kind: op.kind, premises: op.premises, conclusion: op.conclusion, reason });
	}
	for (const [member, id] of target) if (id) groups.get(id)!.members.push(member);
	const moving = new Set<string>();
	for (const [id, group] of groups) {
		const existing = regions.get(id);
		if (existing) {
			const current = new Set(existing.members);
			group.members = group.members.filter(member => !current.has(member));
			if (!group.members.length) continue;
		} else if (group.members.length < MIN_CLUSTER_SIZE) continue;
		for (const member of group.members) moving.add(member);
		accepted.push(group);
	}
	// A heading for a source region that disappears would have no visible effect.
	return accepted.filter(op => op.kind !== "title" ||
		regions.get(op.id)!.members.filter(id => state.ids.has(id) && !moving.has(id)).length >= MIN_CLUSTER_SIZE);
}
