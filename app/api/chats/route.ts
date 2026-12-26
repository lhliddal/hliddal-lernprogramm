import { chainsForSelection, formatChainLine, subjectLabel } from "@/src/core";
import { newGraphContextMessage, type GraphContextPick } from "@/src/core";
import { compactionInFlight, prepareSession, isTurnRunning, listChats, readSettingsRecord, reviewedGraph, stores, subjects, titleFromPrompt } from "@/src/server";
import type { ChatListItem } from "@/src/core";
import { DEFAULT_HYBRID, parseHybridPreferences } from "@/src/core";

/** The session picker's list: record-derived summaries (phase, pending
 *  question) + live liveness — a running turn marks the session busy
 *  (contracts.ts ChatListItem; the store can't see liveness, the route is
 *  the merge point). Owner, minimal-color round: background jobs NO LONGER
 *  count — the sidebar's Background agents section is their channel now
 *  (a running spinner per row would double-signal them), so busy means
 *  exactly "a teach turn is in flight". */
export async function GET() {
	const chats: ChatListItem[] = listChats().map((c) => ({
		...c,
		busy: isTurnRunning(c.id),
		compacting: compactionInFlight(c.id),
	}));
	return Response.json({ chats });
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { title?: unknown; kind?: unknown; graphContext?: unknown; hybrid?: unknown; learningIsolated?: unknown; prepare?: unknown } | null;
	if (body === null) return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	const title = typeof body.title === "string" ? body.title : "";
	// Practice sessions (owner, 2026-10-04): kind "practice" marks the
	// record — the practice agent + its tools from turn 1, no extraction.
	const kind = body.kind === "practice" ? ("practice" as const) : undefined;
	const hybrid = body.hybrid === undefined
		? { ...DEFAULT_HYBRID, ...(kind === "practice" ? { selection: "practice" as const } : {}) }
		: parseHybridPreferences(body.hybrid);
	if (!hybrid || (body.learningIsolated && hybrid.subject) || (body.learningIsolated !== undefined && typeof body.learningIsolated !== "boolean")) return Response.json({ error: "Invalid hybrid preferences" }, { status: 400 });
	if (body.learningIsolated && body.graphContext) return Response.json({ error: "Isolated sessions cannot import graph context" }, { status: 400 });
	if (body.prepare !== undefined && (body.prepare !== true || title.trim())) return Response.json({ error: "Preparation requires an empty start" }, { status: 400 });
	const subject = hybrid.subject ? (await subjects().catch(() => [])).find(s => s.id === hybrid.subject) : undefined;
	if (req.signal.aborted) return new Response(null, { status: 499 });
	const chat = stores.chatStore.createChat(titleFromPrompt(title.trim() || "Neue Sitzung", subjectLabel(subject?.title)), kind, hybrid, body.learningIsolated === true, true);
	// PER-SESSION MODELS (owner, 2026-09-28): a session owns its model +
	// thinking level from birth — stamped verbatim from the STRONG slot,
	// the new-session default. From here the strong slot never reaches
	// this session again: in-session picks write the session's own record
	// (PUT /api/chats/:id/settings). No strong slot configured (fresh BYOK
	// boot) → no stamp; the turn gate's 503 models_not_configured envelope
	// refuses honestly until the setup flow fills the slot.
	const strong = readSettingsRecord()?.models?.strong;
	if (strong?.model) {
		stores.chatStore.saveSettings(chat.id, {
			model: { provider: strong.model.provider, id: strong.model.id },
			thinkingLevel: strong.thinkingLevel,
		});
	}
	// The session's map context (owner, 2026-10-04): the picked
	// propositions ride the CREATION — message[0] is a graph-context
	// marker (a separate custom message BEFORE the learner's first user
	// message), carrying the picks plus the reasoning chains among them.
	// The picks carry their own name/statement (what the learner saw at
	// pick time); the chains derive from the CURRENT graph snapshot.
	const rawPicks = (body.graphContext as { propositions?: unknown } | undefined)?.propositions;
	const picks: GraphContextPick[] = Array.isArray(rawPicks)
		? rawPicks
				.filter(
						(p): p is GraphContextPick =>
							typeof p === "object" &&
							p !== null &&
							typeof (p as GraphContextPick).id === "string" &&
							typeof (p as GraphContextPick).name === "string" &&
							typeof (p as GraphContextPick).statement === "string",
					)
					.slice(0, 64)
			: [];
	if (picks.length > 0) {
		const graph = reviewedGraph(stores.graphStore);
		const byId = new Map(graph.nodes.map((n) => [n.id, n]));
		const pickedNodes = picks.map((p) => byId.get(p.id)).filter((n) => n !== undefined);
		const names = Object.fromEntries(byId);
		const chainLines = chainsForSelection(pickedNodes, graph.chains).map((c) =>
			(c.inferred ? "[Nachträglich abgeleitet] " : "") + formatChainLine(c, names),
		);
		stores.chatStore.saveMessages(chat.id, [newGraphContextMessage(picks, chainLines)]);
	}
	const preparation = body.prepare ? await prepareSession(chat.id, hybrid.subject, subject, req.signal) : undefined;
	return Response.json({ id: chat.id, title: chat.title, ...(preparation ? { preparation } : {}) });
}
