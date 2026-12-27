/** Shared folding of source records and projected review rows. */
import { symmetricRelation } from "./contracts/graph.ts";
import type { GraphChain, GraphEdge, GraphNode, GraphRelation, ProvenancePoint } from "./contracts.ts";
import type { GraphStore } from "./ports.ts";

/** A chain's merge key: sorted premises + conclusion — the identity an
 *  assertion re-stating the same argument merges under. */
export function chainKey(premises: ReadonlyArray<string>, conclusion: string): string {
	return `${[...premises].sort().join("+")}>${conclusion}`;
}

/** Reversing a symmetric relation leaves the same reviewed decision. */
export function canonicalRelation({ from, relation, to }: GraphRelation) {
	if (symmetricRelation(relation) && to < from) [from, to] = [to, from];
	return [from, relation, to] as const;
}

export function relationKey(relation: GraphRelation) {
	return JSON.stringify(canonicalRelation(relation));
}

const samePoint = (a: ProvenancePoint, b: ProvenancePoint): boolean =>
	a.chatId === b.chatId && a.messageId === b.messageId;

/** The deterministic chain-simplification pass (owner, 2026-09-30
 *  evening): drops a candidate only if its premises can derive the
 *  premises of its ranked alternative for the same conclusion. Pure
 *  over the input list; the caller owns the ledger rewrite. Exported for
 *  tests.
 *
 *  Same (premises, conclusion) lines are ONE logical chain (read-time
 *  merge semantics) — a key is kept or dropped as a whole, every
 *  provenance line with it. */
export function simplifyChains(lines: GraphChain[]): GraphChain[] {
	if (lines.length < 2) return lines;

	// Group lines by chain key (logical chains).
	const groups = new Map<string, GraphChain[]>();
	for (const line of lines) {
		const key = chainKey(line.premises, line.conclusion);
		const bucket = groups.get(key);
		if (bucket === undefined) groups.set(key, [line]);
		else bucket.push(line);
	}

	// Ancestry over the FULL chain set: every node id reachable as a
	// premise behind an id (A⟹X makes A an ancestor of X; [X,C]⟹Y makes
	// both A and C ancestors of Y). This memoized, cycle-guarded walk ranks
	// alternatives as before; ancestry does not prove that a chain can fire.
	const premisesOf = new Map<string, string[][]>();
	for (const line of lines) {
		const bucket = premisesOf.get(line.conclusion);
		if (bucket === undefined) premisesOf.set(line.conclusion, [line.premises]);
		else bucket.push(line.premises);
	}
	const ancestryMemo = new Map<string, Set<string>>();
	const ancestry = (id: string, visiting: Set<string>): Set<string> => {
		const memo = ancestryMemo.get(id);
		if (memo !== undefined) return memo;
		const out = new Set<string>();
		if (visiting.has(id)) return out;
		visiting.add(id);
		for (const premises of premisesOf.get(id) ?? []) {
			for (const premise of premises) {
				out.add(premise);
				for (const ancestor of ancestry(premise, visiting)) out.add(ancestor);
			}
		}
		visiting.delete(id);
		ancestryMemo.set(id, out);
		return out;
	};

	// Per conclusion: greedy in (premiseCount, createdAt, key).
	const byConclusion = new Map<
		string,
		Array<{ key: string; premises: string[]; createdAt: string }>
	>();
	for (const [key, bucket] of groups) {
		const head = bucket[0]!; // the representative — its premises stand
		const entry = { key, premises: head.premises, createdAt: head.createdAt };
		const list = byConclusion.get(head.conclusion);
		if (list === undefined) byConclusion.set(head.conclusion, [entry]);
		else list.push(entry);
	}
	const droppedKeys = new Set<string>();
	type Rule = { key: string; conclusion: string; premiseCount: number };
	const indexRules = (): Map<string, Rule[]> => {
		const byPremise = new Map<string, Rule[]>();
		for (const [key, bucket] of groups) {
			const { premises, conclusion } = bucket[0]!;
			const distinctPremises = new Set(premises);
			const rule = { key, conclusion, premiseCount: distinctPremises.size };
			for (const premise of distinctPremises) {
				const uses = byPremise.get(premise);
				if (uses === undefined) byPremise.set(premise, [rule]);
				else uses.push(rule);
			}
		}
		return byPremise;
	};
	let rulesByPremise: Map<string, Rule[]> | undefined;
	const derivesPremises = (available: Set<string>, wanted: string[], conclusion: string): boolean => {
		const missing = new Set(wanted.filter((p) => !available.has(p)));
		if (missing.size === 0) return true;
		rulesByPremise ??= indexRules();
		const reachable = new Set(available);
		const queue = [...available];
		const remaining = new Map<Rule, number>();
		for (let i = 0; i < queue.length; i++) {
			for (const rule of rulesByPremise.get(queue[i]!) ?? []) {
				// A proof cannot use the conclusion it is trying to justify,
				// or rely on a rule already removed by a previous proof.
				if (rule.conclusion === conclusion || droppedKeys.has(rule.key) || reachable.has(rule.conclusion)) continue;
				const count = (remaining.get(rule) ?? rule.premiseCount) - 1;
				if (count > 0) {
					remaining.set(rule, count);
					continue;
				}
				reachable.add(rule.conclusion);
				missing.delete(rule.conclusion);
				if (missing.size === 0) return true;
				queue.push(rule.conclusion);
			}
		}
		return false;
	};
	for (const [conclusion, candidates] of byConclusion) {
		candidates.sort(
			(a, b) =>
				a.premises.length - b.premises.length ||
				a.createdAt.localeCompare(b.createdAt) ||
				a.key.localeCompare(b.key),
		);
		const rankedKeepers: typeof candidates = [];
		for (const candidate of candidates) {
			const candidateSet = new Set(candidate.premises);
			const alternative = rankedKeepers.find((k) => {
				// The original ranking: strict subset, then ancestry-cover.
				if (k.premises.every((p) => candidateSet.has(p))) return true;
				const covered = new Set(k.premises);
				for (const p of k.premises) {
					for (const ancestor of ancestry(p, new Set())) covered.add(ancestor);
				}
				return candidate.premises.every((p) => covered.has(p));
			});
			// Keep the original ranking independent of the proof: rescuing a
			// row must not let it displace other rows the old pass would keep.
			if (alternative === undefined) rankedKeepers.push(candidate);
			else if (derivesPremises(candidateSet, alternative.premises, conclusion)) droppedKeys.add(candidate.key);
		}
	}
	if (droppedKeys.size === 0) return lines;
	return lines.filter((line) => !droppedKeys.has(chainKey(line.premises, line.conclusion)));
}

// ─── derivation (reads only — everything below is recomputable) ─────────────

/** Show a representative explanation without passing raw source records to the canvas. */
export type ProjectedRelation = GraphRelation & Pick<GraphEdge, "reason" | "inferred">;

export interface DerivedGraph {
	relations?: ProjectedRelation[];
	nodes: GraphNode[];
	chains: GraphChain[];
}

export type GraphReader = Pick<GraphStore, "readNodes" | "readChains"> & Partial<Pick<GraphStore, "readRelations">>;

/**
 * The whole graph from the ledgers. Node LINES may repeat an id (link-
 * appends): the FIRST line defines name/statement/createdAt; later
 * lines' statements and aliases join `aliases`, provenance unions — the
 * name never changes after creation. Chain LINES are assertions, merged
 * by (premises, conclusion) with unioned provenance; the first line's
 * arg_ id / premises / createdAt are the chain's identity.
 * `store events, derive state` — this is the only reader that matters.
 */
export function getGraph(graphStore: GraphReader): DerivedGraph {
	// Merge node lines by id (first line defines; later lines add phrasings).
	const byId = new Map<string, GraphNode>();
	for (const line of graphStore.readNodes()) {
		const existing = byId.get(line.id);
		if (!existing) {
			byId.set(line.id, { ...line, aliases: [...line.aliases], provenance: [...line.provenance] });
			continue;
		}
		// A later line's statement is a phrasing, not a replacement.
		for (const phrasing of [line.statement, ...line.aliases]) {
			if (phrasing.length > 0 && !existing.aliases.includes(phrasing)) existing.aliases.push(phrasing);
		}
		for (const pt of line.provenance) {
			if (!existing.provenance.some((q) => samePoint(q, pt))) {
				// Keep each matching extraction or reviewed duplicate tied to its source.
				existing.provenance.push(line.initialTopic && pt === line.provenance[0] ? { ...pt, topic: line.initialTopic } : pt);
			}
		}
	}

	// Merge chain assertion lines by (premises, conclusion): the first
	// line's id/premises/createdAt stand, provenance unions.
	const chains: GraphChain[] = [];
	const byKey = new Map<string, GraphChain>();
	for (const line of graphStore.readChains()) {
		const key = chainKey(line.premises, line.conclusion);
		const existing = byKey.get(key);
		if (existing) {
			for (const pt of line.provenance) {
				if (!existing.provenance.some((q) => samePoint(q, pt))) existing.provenance.push(pt);
			}
		} else {
			const chain: GraphChain = { ...line, premises: [...line.premises], provenance: [...line.provenance] };
			byKey.set(key, chain);
			chains.push(chain);
		}
	}
	// Source assertions stay independently deletable. The map only needs one
	// association, irrespective of how many sources support it.
	const relations = new Map<string, ProjectedRelation>();
	for (const line of graphStore.readRelations?.() ?? []) {
		const [from, relation, to] = canonicalRelation(line);
		if (from === to || !byId.has(from) || !byId.has(to)) continue;
		const key = relationKey(line);
		const prior = relations.get(key);
		if (prior && (!prior.inferred || line.inferred)) continue;
		relations.set(key, { from, relation, to, reason: line.reason, ...(line.inferred && { inferred: true }) });
	}
	return { nodes: [...byId.values()], chains, ...(relations.size && { relations: [...relations.values()] }) };
}
