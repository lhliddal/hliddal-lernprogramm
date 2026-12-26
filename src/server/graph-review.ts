import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { piEngineForSpec } from "../agent/models.ts";
import { reviewGraph } from "../agent/subagents/graph-review.ts";
import { connectionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import type { ChatSettings } from "../core/contracts/chat.ts";
import { messageViewLines, teachingEvidenceMessages } from "../core/coverage.ts";
import { failedOutputCallIds } from "../core/native-messages.ts";
import type { DerivedGraph } from "../core/graph.ts";
import { validSuggestions } from "../core/graph-review.ts";
import { reviewLabel, type ReviewRun, type ReviewStatus, type ReviewSuggestion } from "../core/graph-review-types.ts";
import { settleGraphLayout } from "../core/layout-settle.ts";
import { THINKING_LEVELS } from "../core/settings.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog, validateChatSettings } from "./model-catalog.ts";
import { parseSettingsBody } from "./settings-body.ts";
import { stores } from "./stores.ts";
import { graphContentRevision, graphView } from "./graph.ts";

type Job = NonNullable<ReviewStatus["job"]>;
interface Review {
	job: Job;
	controller: AbortController;
	revision: number;
	sourceSubjects?: Record<string, string>;
}

// One review per local graph. Survives switching views and separate Next route bundles.
const registry = globalThis as typeof globalThis & { __lhGraphReview?: Review };
const { graphStore, chatStore, settingsStore } = stores;

class ReviewError extends Error {}

// Only use anchored tutor prose. Import paths are labels, not file access grants.
function excerptReader(graph: DerivedGraph) {
	const nodes = new Map(graph.nodes.map(node => [node.id, node]));
	const texts = new Map<string, Map<string, string>>();
	return (id: string) => {
		for (const { chatId, messageId } of nodes.get(id)?.provenance ?? []) {
			if (!messageId || chatId.startsWith("src_")) continue;
			if (!texts.has(chatId)) {
				const record = chatStore.getChat(chatId);
				const messages = record ? teachingEvidenceMessages(record) : [];
				const failed = failedOutputCallIds(messages);
				const byId = new Map<string, string>();
				for (const m of messages) {
					const text = messageViewLines(m, m.id, failed).join("\n");
					if (text) byId.set(m.id, text);
				}
				texts.set(chatId, byId);
			}
			const text = texts.get(chatId)?.get(messageId);
			if (text) return text;
		}
	};
}

type Analysis = Omit<Parameters<typeof reviewGraph>[0], "engine"> & ChatSettings;
async function analyze({ model, thinkingLevel, ...options }: Analysis) {
	const settings = settingsStore.readSettings();
	const spec = model ? { ...model, thinkingLevel } : resolveRoleSpec("auditor", settings);
	if (!spec) throw new ReviewError("Wähle ein Modell für diese Prüfung.");
	await refreshConnectionCatalog(spec.provider);
	options.signal.throwIfAborted();
	if (!providerKeyPresent(spec.provider)) throw new ReviewError("Prüfe die Verbindung zum gewählten Modell.");
	if (model && !validateChatSettings({ model }).ok) throw new ReviewError("Das gewählte Modell ist nicht mehr verfügbar.");
	if (!connectionBackgroundAllowed(spec.provider)) throw new ReviewError("Aktiviere für diese Verbindung die Hintergrundnutzung.");
	const engine = piEngineForSpec({ ...spec, thinkingLevel: thinkingLevel ?? spec.thinkingLevel },
		true, undefined, () => settings?.models?.cheap?.cacheRetention);
	return reviewGraph({ ...options, engine });
}

// Use exactly the names, subject titles and proposition ids shown in the graph.
function reviewInput() {
	const { propositions, chains, edges, clusters, sourceSubjects } = graphView();
	const relations = edges.flatMap(({ from, to, relation }) => relation ? [{ from, to, relation }] : []);
	return { graph: { nodes: propositions, chains, relations }, clusters, sourceSubjects };
}

async function run(review: Review, { graph, clusters, sourceSubjects }: ReturnType<typeof reviewInput>, execute: typeof analyze, selection: ChatSettings) {
	const { job, controller: { signal } } = review;
	try {
		const proposals = await execute({
			graph, clusters, sourceSubjects, level: job.level, signal, ...selection,
			excerpt: job.level === "deep" ? excerptReader(graph) : () => undefined,
			onProgress(done, total) {
				job.done = done;
				job.total = total;
				if (review.revision !== graphContentRevision()) throw new ReviewError(stale);
			},
			onUsage(usage) {
				job.tokens += (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
					+ (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
			},
		});
		if (signal.aborted) return;
		if (review.revision !== graphContentRevision()) throw new ReviewError(stale);
		const valid = validSuggestions(graph, proposals, clusters, sourceSubjects);
		// Recheck the automatic subset independently. It must stand on its own
		// even if the user declines every outstanding suggestion.
		const clear = valid.filter(op => op.clear);
		job.suggestions = valid.filter(op => !op.clear);
		if (clear.length) {
			const current = reviewInput();
			if (!isDeepStrictEqual(sourceSubjects, current.sourceSubjects)) throw new ReviewError(stale);
			const automatic = validSuggestions(current.graph, clear, current.clusters, sourceSubjects);
			if (automatic.length) {
				const labels = new Map(graph.nodes.map(n => [n.id, n.name]));
				for (const c of clusters) labels.set(c.id, c.label ?? "Ohne Titel");
				save(graphStore.readReviews(), job, automatic);
				job.applied = automatic.map(op => ({
					label: reviewLabel(op, id => labels.get(id) ?? id), reason: op.reason,
				}));
				review.revision = graphContentRevision();
				if (job.suggestions.length) {
					const next = reviewInput();
					job.suggestions = validSuggestions(next.graph, job.suggestions, next.clusters, next.sourceSubjects);
				}
			}
		}
		job.phase = "ready";
	} catch (error) {
		if (signal.aborted) return;
		job.phase = "failed";
		job.error = error instanceof ReviewError ? error.message
			: "Prüfung fehlgeschlagen. Prüfe das Modell und die Verbindung und versuche es erneut.";
	}
}

const stale = "Der Graph hat sich geändert. Starte die Prüfung erneut.";
const problem = (error: string, status = 409) => Response.json({ error }, { status });

function status(runs: ReviewRun[]) {
	const last = runs.at(-1);
	const review = registry.__lhGraphReview;
	if (review?.job.phase === "ready" && review.job.suggestions.length && review.revision !== graphContentRevision()) {
		review.job = { ...review.job, phase: "failed", error: stale, suggestions: [] };
	}
	const result: ReviewStatus = { job: review?.job };
	if (last) result.last = { id: last.id, createdAt: last.createdAt, level: last.level, count: last.operations.length };
	return Response.json(result);
}

function write(runs: ReviewRun[], changed: ReviewRun["operations"]) {
	graphStore.writeReviews(runs);
	const regroup = changed.some(op => op.kind === "group" || op.kind === "ungroup");
	if (changed.some(op => op.kind !== "title" && op.kind !== "rename")) {
		try { settleGraphLayout(graphStore, chatStore, regroup); }
		catch (err) { console.warn("Graph layout could not be refreshed", err); }
	}
}

// Both decisions belong to one undo step. Persist only graph operations.
function save(runs: ReviewRun[], job: Job, suggestions: ReviewSuggestion[]) {
	const operations = suggestions.map(({ reason: _reason, clear: _clear, ...op }) => op);
	const last = runs.at(-1);
	if (last?.id === job.id) last.operations.push(...operations);
	else runs.push({ id: job.id, level: job.level, createdAt: new Date().toISOString(), operations });
	write(runs, operations);
}

export async function graphReviewRequest(request: Request, execute = analyze) {
	const body = request.method === "GET" ? null : await request.json().catch(() => null);
	try {
		// All decisions after body parsing, including revision checks and the
		// atomic write, are synchronous with respect to extraction and deletion.
		const runs = graphStore.readReviews();
		const current = registry.__lhGraphReview;
		if (request.method === "GET") return status(runs);
		if (!body || typeof body !== "object") return problem("Ungültige Anfrage.", 400);
		const { action, level, id, indices } = body;
		if (action === "start") {
			if (level !== "quick" && level !== "normal" && level !== "deep") return problem("Ungültige Prüftiefe.", 400);
			const parsed = parseSettingsBody({ model: body.model, thinkingLevel: body.thinkingLevel });
			if (!parsed.ok || parsed.settings.model?.provider === ANTIGRAVITY_PROVIDER) return problem("Ungültiges Modell für die Graphprüfung.", 400);
			if (parsed.settings.thinkingLevel !== undefined && !THINKING_LEVELS.includes(parsed.settings.thinkingLevel)) {
				return problem("Ungültige Denkstufe.", 400);
			}
			if (current) return problem("Es gibt bereits eine Prüfung. Lade den Stand erneut.");
			const input = reviewInput();
			if (!input.graph.nodes.length) return problem("Der Graph enthält noch keine Aussagen.");
			const review: Review = {
				job: { id: randomUUID(), level, phase: "running", done: 0, total: 0, tokens: 0, suggestions: [] },
				controller: new AbortController(), revision: graphContentRevision(), sourceSubjects: input.sourceSubjects,
			};
			registry.__lhGraphReview = review;
			void run(review, input, execute, parsed.settings);
			return status(runs);
		}
		if (typeof id !== "string") return problem("Prüfung fehlt.", 400);
		if (action === "undo") {
			const last = runs.at(-1);
			if ((current && current.job.id !== id) || !last || id !== last.id) return problem("Lade den aktuellen Stand, bevor du den Durchlauf rückgängig machst.");
			write(runs.slice(0, -1), last.operations);
			delete registry.__lhGraphReview;
			return status(runs.slice(0, -1));
		}
		if (!current || current.job.id !== id) return problem("Prüfung nicht mehr verfügbar. Lade den Stand erneut.");
		// Completion may win the race with a click on "cancel". Show the
		// applied changes and undo action instead of discarding the receipt.
		if (action === "cancel" && current.job.applied?.length) return status(runs);
		if (action === "cancel" || action === "dismiss") {
			current.controller.abort();
			delete registry.__lhGraphReview;
			return status(runs);
		}
		if (action !== "apply") return problem("Unbekannte Aktion.", 400);
		const { job } = current;
		if (job.phase !== "ready") return problem("Keine Vorschau verfügbar.");
		if (current.revision !== graphContentRevision()) return problem(stale);
		if (!Array.isArray(indices) || !indices.length || indices.some(i => !Number.isInteger(i) || i < 0 || i >= job.suggestions.length)) {
			return problem("Ungültige Auswahl.", 400);
		}
		const selected = new Set(indices);
		const proposals = job.suggestions.filter((_, i) => selected.has(i));
		const { graph, clusters, sourceSubjects } = reviewInput();
		// Moving a chat between subjects leaves the graph ledgers untouched.
		if (proposals.some(op => op.kind === "group" || op.kind === "ungroup") && !isDeepStrictEqual(current.sourceSubjects, sourceSubjects)) return problem(stale);
		const valid = validSuggestions(graph, proposals, clusters, sourceSubjects);
		if (valid.length !== proposals.length) return problem("Diese Auswahl ist nicht mehr anwendbar. Prüfe die Vorschläge erneut.");
		save(runs, job, valid);
		delete registry.__lhGraphReview;
		return status(runs);
	} catch {
		return problem("Die Graphprüfung konnte nicht gelesen oder gespeichert werden.", 500);
	}
}
