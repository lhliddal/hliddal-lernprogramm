import { Type } from "typebox";
import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import { getGraph, graphSessionIndex, graphSessionPropositions } from "../../core/graph.ts";
import type { ChatStore, GraphStore } from "../../core/ports.ts";
import { createPropositionCandidateSearch, propositionCandidateBatch, type CandidateBatch, type CandidateProposition, type CandidateRequest } from "../../core/proposition-candidates.ts";

/**
 * Read-only coverage tools for the prober, practitioner and ILM. Return
 * session metadata and proposition names through the same graph as the UI.
 * Statement text and transcripts stay outside the tool results. The server
 * applies graphToolsEnabled before passing the stores to each agent.
 */

/** What the graph tools close over: the stores the session views read. */
export interface GraphToolContext {
	chatStore: ChatStore;
	graphStore: GraphStore;
}

const listSessionsInput = Type.Object({});

const sessionId = Type.String({
	minLength: 1,
	description: "The session's id exactly as list_sessions reported it (a chat id or a notes source id)",
});
const listPropositionsInput = Type.Object({ session: sessionId });
const auditorListInput = Type.Object({
	session: sessionId,
	offset: Type.Optional(Type.Integer({ minimum: 0, description: "Start at zero or use nextOffset from the preceding page." })),
});
const SESSION_PAGE_SIZE = 20;

export function proberGraphTools(ctx: GraphToolContext): Record<string, AgentTool<any>> {
	const deps = { chatStore: ctx.chatStore, graphStore: ctx.graphStore };
	return {
		list_sessions: {
			name: "list_sessions",
			label: "list_sessions",
			description:
				"List the sessions of the learner's persistent knowledge graph — every chat or imported-notes file that ever contributed a proposition, most recent first. Birth-session clusters group propositions by where each first entered the graph, and session names are those clusters' labels. " +
				"Each line: the session's name, kind (chat/file), how many propositions were born in it, its dates, and its id — use that id with list_propositions. " +
				"This index gives a compact overview of coverage, not learner understanding.",
			parameters: listSessionsInput,
			execute: serverExecute("list_sessions", listSessionsInput, async (): Promise<string> => {
				const sessions = graphSessionIndex(deps);
				if (sessions.length === 0) return "The knowledge graph is empty — no session has contributed propositions yet.";
				const lines = sessions.map((s, i) =>
					`${i + 1}. ${s.name} (${s.kind}, ${s.propositions} proposition${s.propositions === 1 ? "" : "s"}, ` +
					`born ${s.createdAt ?? "unknown date"}${s.updatedAt ? `, last active ${s.updatedAt}` : ""}) — id: ${s.id}`,
				);
				return `${sessions.length} session(s) in the knowledge graph, most recent first:\n${lines.join("\n")}`;
			}),
		},
		list_propositions: {
			name: "list_propositions",
			label: "list_propositions",
			description:
				"List the propositions first recorded in the knowledge graph from that source. " +
				"Names only — no statement text, full transcript or record of learner mastery.",
			parameters: listPropositionsInput,
			execute: serverExecute("list_propositions", listPropositionsInput, async ({ session }): Promise<string> => {
				const propositions = graphSessionPropositions(deps, session);
				if (propositions.length === 0) {
					return `No propositions born in session "${session}". Call list_sessions for the current ids.`;
				}
				const lines = propositions.map((p) => `- ${p.name}`);
				return `${propositions.length} proposition(s) covered in this session:\n${lines.join("\n")}`;
			}),
		},
	};
}

// The importer and reviewer use the same search over their own snapshot.
// Translations and notation are retrieval hints, never source material.
export const basisTerms = Type.Array(Type.String({ minLength: 1, maxLength: 100, pattern: "\\S" }), {
	minItems: 1, maxItems: 5,
	description: "Search terms for one prerequisite or method actually used. Include alternative names, translations and distinctive notation where helpful. Omit if none.",
});

export interface AuditorCandidateBatch {
	matches: Array<{ propositionId: string; candidateIds: string[]; nextCursor: string | null }>;
	candidates: CandidateBatch["candidates"];
}

interface CandidateLookup extends Omit<CandidateRequest, "offset"> {
	cursor?: string;
}

const findInput = Type.Object({
	propositions: Type.Array(Type.Object({
		id: Type.String({ minLength: 1, description: "A finding or focus id." }),
		basis: Type.Optional(basisTerms),
		hints: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 100 }), {
			maxItems: 5, description: "Add vocabulary to the entire claim. Omit when using basis.",
		})),
		cursor: Type.Optional(Type.String({ minLength: 1, description: "Use nextCursor with the same id and no other fields to continue that query." })),
	}, { additionalProperties: false }), { minItems: 1, maxItems: 4, description: "Only specific gaps. Use each id once." }),
}, { additionalProperties: false });

/** Each section gets its own visible ids and cursors. Exclude only the
 * statements already in its prompt, never a subject or a component. */
export function createCandidateLookup(
	search: ReturnType<typeof createPropositionCandidateSearch>,
	propositions: readonly CandidateProposition[],
	exclude?: ReadonlySet<string>,
) {
	const seenNodeIds = new Set<string>();
	const searchedBases = new Set<string>();
	const continuations = new Map<string, CandidateRequest>();
	const tokens = new Map<string, string>();
	function lookup(requests: readonly CandidateLookup[]): AuditorCandidateBatch {
		const queries = requests.map((request): CandidateRequest => {
			if (request.cursor === undefined) return {
				id: request.id, hints: request.hints?.slice(), basis: request.basis?.slice(),
			};
			if (request.hints || request.basis) throw new Error("A continuation already fixes its query. Omit hints and basis, or omit cursor to start a new search.");
			const query = continuations.get(request.cursor);
			if (!query || query.id !== request.id) throw new Error("Unknown cursor for this finding and audit. Start a fresh lookup without cursor.");
			return query;
		});
		const batch = propositionCandidateBatch(search, propositions, queries, exclude);
		for (const { id } of batch.candidates) seenNodeIds.add(id);
		for (const { id, basis } of queries) if (basis) searchedBases.add(id);
		return {
			matches: batch.matches.map((match, index) => {
				let nextCursor: string | null = null;
				if (match.nextOffset !== null) {
					const query = { ...queries[index]!, offset: match.nextOffset };
					const key = JSON.stringify([query.id, query.hints ?? [], query.basis, query.offset]);
					nextCursor = tokens.get(key) ?? randomUUID();
					tokens.set(key, nextCursor);
					continuations.set(nextCursor, query);
				}
				return { propositionId: match.propositionId, candidateIds: match.candidateIds, nextCursor };
			}),
			candidates: batch.candidates,
		};
	}
	const tool: AgentTool<any> = {
		name: "find_candidates",
		label: "find_candidates",
		description:
			"Search available statements across subjects and sources by wording and aliases. " +
			"Use basis to search ONLY for a concept used by the focus claim (two hits). " +
			"Otherwise search the full claim and optional hints (five hits). " +
			"Compare actual statements and conditions. Search rank alone justifies no connection. Continue only for a promising gap.",
		parameters: findInput,
		execute: serverExecute("find_candidates", findInput, async input => lookup(input.propositions)),
	};
	return { lookup, tool, seenNodeIds, searchedBases };
}

export function prepareAuditorReview(ctx: GraphToolContext, propositions: readonly CandidateProposition[] = []): {
	initialCandidates: AuditorCandidateBatch;
	foundations?: AuditorCandidateBatch;
	seenNodeIds: ReadonlySet<string>;
	tools: Record<string, AgentTool<any>>;
} {
	const deps = { chatStore: ctx.chatStore, graphStore: ctx.graphStore };
	const search = createPropositionCandidateSearch(getGraph(deps.graphStore).nodes);
	const { lookup, tool, seenNodeIds } = createCandidateLookup(search, propositions);
	// The first finding owns each id, just as in the merger.
	const unique = new Map<string, CandidateProposition>();
	for (const p of propositions) if (!unique.has(p.id)) unique.set(p.id, p);
	const initialCandidates = lookup([...unique.keys()].map(id => ({ id })));
	const requests = [...unique.values()].flatMap(({ id, basis }) => basis?.length ? [{ id, basis }] : []);
	const foundations = requests.length ? lookup(requests) : undefined;
	if (foundations) {
		// Share a full record across both rankings, preserving any additional
		// source wording found only by the prerequisite query.
		const shown = new Map(initialCandidates.candidates.map(c => [c.id, c]));
		foundations.candidates = foundations.candidates.filter(c => {
			const prior = shown.get(c.id);
			if (!prior) return true;
			prior.matchedAliases = [...new Set([...prior.matchedAliases, ...c.matchedAliases])];
			return false;
		});
	}
	const tools: Record<string, AgentTool<any>> = {
		find_candidates: tool,
		list_sessions: {
			name: "list_sessions",
			label: "list_sessions",
			description:
				"List the knowledge graph's birth sessions — every chat or imported-notes file that ever contributed a proposition. " +
				"Each line: name, kind, proposition count, id. Use the id with list_propositions to see what a session covered.",
			parameters: Type.Object({}),
			execute: serverExecute("list_sessions", Type.Object({}), async (): Promise<string> => {
				const sessions = graphSessionIndex(deps);
				if (sessions.length === 0) return "The knowledge graph is empty — no session has contributed propositions yet.";
				const lines = sessions.map((s, i) => `${i + 1}. ${s.name} (${s.kind}, ${s.propositions} proposition${s.propositions === 1 ? "" : "s"}) — id: ${s.id}`);
				return `${sessions.length} session(s):\n${lines.join("\n")}`;
			}),
		},
		list_propositions: {
			name: "list_propositions",
			label: "list_propositions",
			description:
				`Read up to ${SESSION_PAGE_SIZE} full statements first recorded in one session. Use nextOffset only if another page is needed.`,
			parameters: auditorListInput,
			execute: serverExecute("list_propositions", auditorListInput, async ({ session, offset = 0 }): Promise<string> => {
				const propositions = graphSessionPropositions(deps, session);
				if (propositions.length === 0) return `No propositions born in session "${session}". Call list_sessions for the current ids.`;
				if (offset >= propositions.length) return "No more propositions in this session.";
				const nodes = new Map(getGraph(deps.graphStore).nodes.map((n) => [n.id, n]));
				const end = offset + SESSION_PAGE_SIZE;
				const lines = propositions.slice(offset, end).map((p) => {
					const node = nodes.get(p.nodeId);
					if (node) seenNodeIds.add(node.id);
					return `- ${p.nodeId} :: ${p.name}\n  statement: ${node?.statement ?? "(unknown)"}`;
				});
				if (end < propositions.length) lines.push(`nextOffset: ${end}`);
				return `${propositions.length} proposition(s) born in this session:\n${lines.join("\n")}`;
			}),
		},
	};
	return { initialCandidates, foundations, seenNodeIds, tools };
}
