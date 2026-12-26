import { createHash } from "node:crypto";
import type { GraphChain } from "./contracts/graph.ts";
import { getGraph, simplifyChains, type DerivedGraph } from "./graph-ledgers.ts";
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

	function apply(op: ReviewOperation, run: Pick<ReviewRun, "id" | "createdAt">): boolean {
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
	return { apply, project };
}

export function projectReviews(graph: DerivedGraph, runs: readonly ReviewRun[]): DerivedGraph {
	if (!runs.length) return graph;
	const state = reviewState(graph);
	for (const run of runs) for (const op of run.operations) state.apply(op, run);
	return state.project();
}

export function validSuggestions(graph: DerivedGraph, suggestions: readonly ReviewSuggestion[]): ReviewSuggestion[] {
	const state = reviewState(graph);
	const accepted: ReviewSuggestion[] = [];
	// Review the proposed identities first so a cross-batch duplicate cannot
	// make an already sourced chain appear as a fresh derivation.
	const ordered = [...suggestions].sort((a, b) => Number(b?.kind === "merge") - Number(a?.kind === "merge"));
	for (const op of ordered) {
		if (typeof op?.reason !== "string" || !op.reason.trim()) continue;
		if (!state.apply(op, { id: "preview", createdAt: "" })) continue;
		const reason = op.reason.trim();
		accepted.push(op.kind === "merge"
			? { kind: op.kind, from: op.from, into: op.into, reason }
			: { kind: op.kind, premises: op.premises, conclusion: op.conclusion, reason });
	}
	return accepted;
}
