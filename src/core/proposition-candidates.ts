import type { GraphNode } from "./contracts/graph.ts";

/** Retrieval only: scores rank lexical candidates, never decide identity. */
export interface CandidateProposition {
	id: string;
	name: string;
	statement: string;
	aliases: readonly string[];
	/** Temporary search terms for a concept used by this claim. Never aliases. */
	basis?: readonly string[];
}

export interface CandidateRequest {
	id: string;
	hints?: readonly string[];
	basis?: readonly string[];
	offset?: number;
}

export interface CandidateBatch {
	matches: Array<{
		propositionId: string;
		candidateIds: string[];
		offset: number;
		totalCandidates: number;
		hasMore: boolean;
		nextOffset: number | null;
	}>;
	candidates: Array<{
		id: string;
		name: string;
		statement: string;
		matchedAliases: string[];
		sessions: string[];
	}>;
}

export const CANDIDATE_PAGE_SIZE = 5;
const BASIS_PAGE_SIZE = 2;

// Ignore common function words while keeping negations and domain terms.
const STOP_WORDS = new Set((
	"a an the and or of to in on at by for from with as is are was were be been being " +
	"it its this that these those which who whose their them they we our you your " +
	"can could may might must will would should has have had does do did " +
	"such than then when where each every any all also into through " +
	"der die das den dem des ein eine einer eines einem einen und oder ist sind von für mit im am zu zum zur wird werden"
).split(" "));

// Match common Unicode and TeX spellings in the index only. The reviewer
// still sees the original notation, including case, operators and scope.
const mathNames: Record<string, string> = {
	α: "alpha", β: "beta", γ: "gamma", δ: "delta", ε: "epsilon", ζ: "zeta", η: "eta", θ: "theta",
	ι: "iota", κ: "kappa", λ: "lambda", μ: "mu", ν: "nu", ξ: "xi", ο: "omicron", π: "pi",
	ρ: "rho", σ: "sigma", τ: "tau", υ: "upsilon", φ: "phi", χ: "chi", ψ: "psi", ω: "omega",
	"∂": "partial", "∇": "nabla", "∫": "int", "∑": "sum", "∏": "prod", "∞": "infty", "√": "sqrt",
};

function words(text: string): string[] {
	const normalized = text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹₀-₉]+/gu, " $& ")
		.normalize("NFKC").toLowerCase()
		.replace(/\\(?:left|right|mathrm|mathbf|mathcal|mathbb|operatorname|text)\b/g, " ")
		.replace(/(?<!\p{Script=Greek})[α-ω](?!\p{Script=Greek})|[∂∇∫∑∏∞√]/gu,
			symbol => mathNames[symbol] ? " " + mathNames[symbol] + " " : symbol);
	return (normalized.match(/[\p{L}\p{N}]+/gu) ?? [])
		.filter((word) => !STOP_WORDS.has(word));
}

interface TextIndex {
	terms: Map<string, number>;
	length: number;
	alias?: string;
}

function indexText(text: string, alias?: string): TextIndex {
	const tokens = words(text);
	const terms = new Map<string, number>();
	for (const token of tokens) terms.set(token, (terms.get(token) ?? 0) + 1);
	return { terms, length: tokens.length, alias };
}

// Only a complete, sufficiently long word may match the start of a compound.
// A common prefix alone or a short fragment like "form" is too noisy.
const MIN_COMPOUND_WORD = 7;

/** One immutable, in-memory index per audit. Each canonical/alias phrasing is
 * scored separately so a node is not penalized for accumulating many aliases.
 * Document frequency counts NODES, not aliases; repeated phrasings cannot
 * inflate a term's frequency or produce duplicate candidates.
 *
 * BM25 uses the standard k1=1.2, b=0.75. Query words are a union (not an exact
 * phrase or an AND condition). Hints add vocabulary to the actual proposition.
 * A basis lookup below makes an independent query for the underlying concept.
 * There is no network, embedding model, persistent cache,
 * equivalence threshold, or cross-call "already seen" filtering.
 */
export function createPropositionCandidateSearch(nodes: readonly GraphNode[]) {
	const indexed = nodes.map((node) => ({
		node,
		texts: [
			indexText(`${node.name} ${node.statement}`),
			...[...new Set(node.aliases)].filter((alias) => alias !== node.statement)
				.map((alias) => indexText(`${node.name} ${alias}`, alias)),
		],
	}));
	// A targeted follow-up should only score records that share a search term.
	const postings = new Map<string, typeof indexed>();
	let totalLength = 0;
	let textCount = 0;
	for (const entry of indexed) {
		const nodeTerms = new Set<string>();
		for (const text of entry.texts) {
			totalLength += text.length;
			textCount++;
			for (const term of text.terms.keys()) nodeTerms.add(term);
		}
		for (const term of nodeTerms) {
			const list = postings.get(term);
			if (list) list.push(entry);
			else postings.set(term, [entry]);
		}
	}
	const averageLength = totalLength / textCount || 1;
	const byPrefix = new Map<string, string[]>();
	for (const word of postings.keys()) {
		if (word.length < MIN_COMPOUND_WORD) continue;
		const key = word.slice(0, MIN_COMPOUND_WORD);
		const group = byPrefix.get(key);
		if (group) group.push(word);
		else byPrefix.set(key, [word]);
	}
	function idf(term: string) {
		const df = postings.get(term)?.length ?? 0;
		return Math.log(1 + (indexed.length - df + 0.5) / (df + 0.5));
	}

	return (proposition: CandidateProposition, hints: readonly string[] = []) => {
		const query = new Set(words([proposition.name, proposition.statement, ...proposition.aliases, ...hints].join(" ")));
		// Expand once per query. Even a long source digest then scores each
		// statement in time proportional to its own length.
		const weights = new Map<string, number>();
		for (const term of query) {
			const weight = idf(term);
			weights.set(term, weight);
			for (const word of byPrefix.get(term.slice(0, MIN_COMPOUND_WORD)) ?? []) {
				if (query.has(word) || !(word.startsWith(term) || term.startsWith(word))) continue;
				// A rare compound must not outweigh an exact match for its base.
				const partial = 0.5 * Math.min(weight, idf(word));
				weights.set(word, Math.max(weights.get(word) ?? 0, partial));
			}
		}
		const hits: Array<{ node: GraphNode; score: number; matchedAlias?: string }> = [];
		const matches = new Set<typeof indexed[number]>();
		for (const term of weights.keys()) for (const entry of postings.get(term) ?? []) matches.add(entry);
		for (const { node, texts } of matches) {
			let bestScore = 0;
			let matchedAlias: string | undefined;
			for (const text of texts) {
				let score = 0;
				for (const [term, tf] of text.terms) {
					const weight = weights.get(term);
					if (weight === undefined) continue;
					score += weight * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * text.length / averageLength));
				}
				if (score > bestScore) {
					bestScore = score;
					// An alias is useful evidence only when its own wording
					// matched, rather than just the repeated canonical name.
					matchedAlias = text.alias && words(text.alias).some((term) => weights.has(term)) ? text.alias : undefined;
				}
			}
			if (bestScore > 0) hits.push({ node, score: bestScore, matchedAlias });
		}
		return hits.sort((a, b) => b.score - a.score || (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0));
	};
}

/** Reject bad ids/offsets before returning any part of a batch. Every call is
 * stateless: repeating a request returns the same page, never a hidden miss. */
export function propositionCandidateBatch(
	search: ReturnType<typeof createPropositionCandidateSearch>,
	propositions: readonly CandidateProposition[],
	requests: readonly CandidateRequest[],
	exclude?: ReadonlySet<string>,
): CandidateBatch {
	// Match mergeFindings: accepted repeated ids refer to their FIRST finding.
	// Searching the last occurrence could return a verdict for another claim.
	const byId = new Map<string, CandidateProposition>();
	for (const proposition of propositions) {
		if (!byId.has(proposition.id)) byId.set(proposition.id, proposition);
	}
	const seen = new Set<string>();
	for (const request of requests) {
		if (!byId.has(request.id)) throw new Error(`Unknown proposition id "${request.id}". Use an id from the proposed findings.`);
		if (seen.has(request.id)) throw new Error(`Repeated proposition id "${request.id}". Combine its hints in one request.`);
		if (!Number.isSafeInteger(request.offset ?? 0) || (request.offset ?? 0) < 0) throw new Error("offset must be a nonnegative safe integer.");
		if (request.basis && (request.hints || !request.basis.some(term => term.trim()))) throw new Error("Use nonempty basis terms without hints.");
		seen.add(request.id);
	}
	const candidates = new Map<string, CandidateBatch["candidates"][number]>();
	const matches = requests.map((request) => {
		// Rare words from a particular application can swamp every result
		// for its prerequisite. Keep their rankings and pagination separate.
		const target = request.basis
			? { id: request.id, name: "", statement: request.basis.join(" "), aliases: [] }
			: byId.get(request.id)!;
		const ranked = search(target, request.hints);
		const hits = exclude ? ranked.filter(hit => !exclude.has(hit.node.id)) : ranked;
		const offset = request.offset ?? 0;
		const page = hits.slice(offset, offset + (request.basis ? BASIS_PAGE_SIZE : CANDIDATE_PAGE_SIZE));
		for (const { node, matchedAlias } of page) {
			let candidate = candidates.get(node.id);
			if (!candidate) {
				candidate = {
					id: node.id, name: node.name, statement: node.statement, matchedAliases: [],
					sessions: [...new Set(node.provenance.map((point) => point.chatId))],
				};
				candidates.set(node.id, candidate);
			}
			if (matchedAlias && !candidate.matchedAliases.includes(matchedAlias)) candidate.matchedAliases.push(matchedAlias);
		}
		const hasMore = offset + page.length < hits.length;
		return {
			propositionId: request.id, candidateIds: page.map((hit) => hit.node.id), offset,
			totalCandidates: hits.length, hasMore, nextOffset: hasMore ? offset + page.length : null,
		};
	});
	return { matches, candidates: [...candidates.values()] };
}
