import { recordReview, reviewTasks } from "./review-plan.ts";
import { protectedPlacement, personalPlacements, preserveReviewedConnections } from "../core/review-structure.ts";
import { importExcerptReader } from "./review-sources.ts";
import { planGraphChat, reviewScope, type GraphConversation, type GraphPlan } from "../agent/subagents/graph-chat.ts";
import { graphConversation, subjectPreview } from "./graph-chat.ts";
import { saveSubjectCatalog } from "./subject-catalog.ts";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "../../config.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { reviewProblem, ReviewSectionError } from "../agent/subagents/review-section.ts";
import { digest, readSubjectCatalog } from "../agent/subjects.ts";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { piEngineForSpec } from "../agent/models.ts";
import { verifyReview, reviewGraph, ReviewImageError, ReviewInputChanged, type ReviewCheckpoint, type ReviewContinuation } from "../agent/subagents/graph-review.ts";
import { connectionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import type { ChatSettings } from "../core/contracts/chat.ts";
import { messageViewLines, teachingEvidenceMessages } from "../core/coverage.ts";
import { failedOutputCallIds } from "../core/native-messages.ts";
import type { DerivedGraph } from "../core/graph.ts";
import { applySubjectPlacements } from "../core/graph-topics.ts";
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
	selection: ChatSettings;
	completed?: ReviewCheckpoint;
	continuation?: ReviewContinuation;
	conversation?: ReturnType<typeof graphConversation>;
	preview?: ReturnType<typeof subjectPreview>;
	controller: AbortController;
	revision: number;
	sourceSubjects?: Record<string, string>;
}

// One review per local graph. Survives switching views and separate Next route bundles.
const registry = globalThis as typeof globalThis & { __lhGraphReview?: Review };
const { graphStore, chatStore, settingsStore } = stores;

class ReviewError extends Error {}

const checkpointFile = join(PATHS.graph, "review-checkpoint.json");

// Only the validated section results and resume metadata belong on disk.
// Do not persist prompts, model transcripts, source images or credentials.
function checkpoint(review: Review) {
	const { job, revision, selection, completed, sourceSubjects, continuation } = review;
	if ((!completed?.length && !continuation) || review.controller.signal.aborted || registry.__lhGraphReview !== review) return;
	delete job.saveError;
	const payload = { job, revision, selection, completed, sourceSubjects, continuation };
	try {
		writeFileAtomicSync(checkpointFile, JSON.stringify({ checksum: digest(JSON.stringify(payload)), payload }), { mode: 0o600 });
	} catch {
		job.saveError = "Der aktuelle Zwischenstand konnte nicht gespeichert werden. Lass die App offen und prüfe den freien Speicherplatz.";
	}
}

function discardCheckpoint() {
	rmSync(checkpointFile, { force: true });
}

function restoreReview(): Review | undefined {
	let data: string;
	try { data = readFileSync(checkpointFile, "utf8"); }
	catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
		throw err;
	}
	let saved: Omit<Review, "controller">;
	try {
		const { checksum, payload } = JSON.parse(data);
		if (digest(JSON.stringify(payload)) !== checksum) throw new Error();
		saved = payload;
	} catch {
		console.warn("[graph-review] Beschädigter Zwischenstand wird ignoriert.");
		return;
	}
	const { job } = saved;
	const unchanged = saved.revision === graphContentRevision() &&
		isDeepStrictEqual(saved.sourceSubjects, reviewInput().sourceSubjects);
	job.phase = "failed";
	job.canResume = unchanged;
	delete job.retry;
	job.error = unchanged ? job.error ?? "Die Prüfung wurde beim Beenden der App unterbrochen." : stale;
	return { ...saved, controller: new AbortController() };
}

// Use anchored chat passages or excerpts captured at import, never a path from a label.
function excerptReader(graph: DerivedGraph) {
	const imported = importExcerptReader(graph);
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
		return imported(id);
	};
}

type Analysis = Omit<Parameters<typeof reviewGraph>[0], "engine"> & ChatSettings & { chat?: GraphConversation; onPlan: (plan: GraphPlan) => void };
async function analyze({ model, thinkingLevel, chat, onPlan, ...options }: Analysis) {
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
	const input = { ...options, engine };
	if (!chat) {
		const runs = graphStore.readReviews();
		let sections = 0;
		const proposals = await reviewGraph({ ...input,
			onProgress(done, total) {
				sections = total;
				input.onProgress(done, total);
			},
		});
		const placed = personalPlacements(runs, input.graph.nodes, input.sourceSubjects);
		// Explicit personal choices are outside unattended review.
		const eligible = preserveReviewedConnections(runs, input.graph, proposals)
			.filter(op => !("members" in op && protectedPlacement(placed, op)));
		return verifyReview(input, eligible, placed, sections);
	}
	const plan = await planGraphChat(chat, input);
	onPlan(plan);
	if (!plan.review) return [];
	const scoped = reviewScope(input, chat, plan.review);
	if (!scoped.graph.nodes.length) throw new ReviewError("Keine passenden Knoten gefunden. Präzisiere den Bereich.");
	return reviewGraph(scoped);
}

// Use exactly the names, subject titles and proposition ids shown in the graph.
function reviewInput() {
	const view = graphView();
	const { propositions, chains, edges, clusters, sourceSubjects } = view;
	const relations = edges.flatMap(({ from, to, relation }) => relation ? [{ from, to, relation }] : []);
	return { view, graph: { nodes: propositions, chains, relations }, clusters, sourceSubjects };
}

async function run(review: Review, { view, graph, clusters, sourceSubjects }: ReturnType<typeof reviewInput>, execute: typeof analyze) {
	const { job, controller: { signal } } = review;
	const selected = review.selection.model;
	job.reviewModel = selected ? [selected.provider, selected.id, review.selection.thinkingLevel].filter(Boolean).join(" · ") : undefined;
	try {
		const proposedSubjects = { ...sourceSubjects };
		const catalog = job.level === "deep" && !review.conversation ? graphConversation(view, []).chat : undefined;
		const subjectIds = new Set(catalog?.subjects.map(s => s.id));
		const track = !job.chat && job.level !== "quick";
		const input = { graph, clusters, sourceSubjects };
		const tasks = track && job.level === "normal" ? reviewTasks(input, graphStore.readReviews()) : undefined;
		const proposals = tasks?.size === 0 ? [] : await execute({
			tasks,
			catalog,
			graph, clusters, sourceSubjects: proposedSubjects, level: job.level, signal, ...review.selection, completed: review.completed, continuation: review.continuation,
			chat: review.conversation?.chat,
			onPlan(plan) {
				if (!review.conversation || !job.chat) return;
				const preview = subjectPreview(review.conversation, plan);
				if (!preview) throw new ReviewError("Fachname fehlt oder ist doppelt. Gib das bestehende Fach genauer an.");
				job.chat.answer = plan.answer;
				if (preview.changes.length) {
					review.preview = preview;
					applySubjectPlacements(proposedSubjects, preview.assignments);
					job.chat.changes = preview.changes;
				}
			},
			excerpt: excerptReader(graph),
			onProgress(done, total) {
				if (done >= job.done) {
					job.done = done;
					job.total = total;
					delete job.retry;
				}
				if (review.revision !== graphContentRevision()) throw new ReviewError(stale);
			},
			onCheckpoint(done) {
				if (done !== undefined) job.done = Math.max(done, job.done);
				checkpoint(review);
			},
			onRetry(message) {
				job.retries = (job.retries ?? 0) + 1;
				job.retry = message;
			},
			onUsage(usage) {
				const sum = job.usage ??= { calls: 0, input: 0, output: 0, read: 0, write: 0 };
				sum.calls++;
				sum.input += usage.inputTokens ?? 0;
				sum.output += usage.outputTokens ?? 0;
				sum.read += usage.cacheReadTokens ?? 0;
				sum.write += usage.cacheWriteTokens ?? 0;
				job.tokens += (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
			},
		});
		if (signal.aborted || registry.__lhGraphReview !== review) return;
		if (review.revision !== graphContentRevision()) throw new ReviewError(stale);
		const runs = graphStore.readReviews();
		const eligible = job.chat ? proposals : preserveReviewedConnections(runs, graph, proposals);
		const valid = validSuggestions(graph, eligible, clusters, proposedSubjects, subjectIds);
		// Graph chat can still offer an explicit change to a personal placement.
		const placed = personalPlacements(runs, graph.nodes, sourceSubjects);
		for (const op of valid) {
			if ("members" in op && protectedPlacement(placed, op)) delete op.clear;
		}
		if (catalog && valid.some(op => op.kind === "assign")) {
			job.labels = Object.fromEntries([...catalog.sources.map(s => [s.id, s.label]), ...catalog.subjects.map(s => [s.id, s.title])]);
		}
		// Recheck the automatic subset independently. It must stand on its own
		// even if the user declines every outstanding suggestion.
		const clear = review.preview ? [] : valid.filter(op => op.clear);
		job.suggestions = review.preview ? valid : valid.filter(op => !op.clear);
		if (track || clear.length) {
			const current = reviewInput();
			if (!isDeepStrictEqual(sourceSubjects, current.sourceSubjects)) throw new ReviewError(stale);
			const automatic = clear.length ? validSuggestions(current.graph, clear, current.clusters, sourceSubjects) : [];
			if (automatic.length) {
				const labels = new Map(graph.nodes.map(n => [n.id, n.name]));
				for (const c of clusters) labels.set(c.id, c.label ?? "Ohne Titel");
				const settling = save(runs, job, automatic);
				review.revision = graphContentRevision();
				await settling;
				job.applied = automatic.map(op => ({
					label: reviewLabel(op, id => labels.get(id) ?? id), reason: op.reason,
				}));
				if (job.suggestions.length) {
					const next = reviewInput();
					job.suggestions = validSuggestions(next.graph, job.suggestions, next.clusters, next.sourceSubjects, subjectIds);
				}
			}
		}
		if (track && review.revision === graphContentRevision()) recordReview(clear.length ? reviewInput() : input);
		if (signal.aborted || registry.__lhGraphReview !== review) return;
		if (review.completed) {
			delete job.saveError;
			try { discardCheckpoint(); } catch { job.saveError = "Zwischenstand konnte nicht gelöscht werden."; }
		}
		delete review.completed;
		delete job.retry;
		job.phase = "ready";
	} catch (error) {
		if (signal.aborted || registry.__lhGraphReview !== review) return;
		job.phase = "failed";
		delete job.retry;
		job.error = reviewFailure(error);
		if (review.completed && (review.revision !== graphContentRevision() || job.applied)) {
			delete review.completed;
			try { discardCheckpoint(); } catch { job.saveError = "Zwischenstand konnte nicht gelöscht werden."; }
		}
		if (review.completed && (review.completed.length || review.continuation)) {
			job.canResume = true;
			checkpoint(review);
		}
	}
}

// Provider messages can contain credentials or excerpts. Only display known categories.
function reviewFailure(error: unknown) {
	if (error instanceof ReviewInputChanged) return "Die Prüfdaten passen nicht zum Zwischenstand. Wähle das vorherige Modell oder starte die Prüfung neu.";
	if (error instanceof ReviewImageError || error instanceof ReviewError || error instanceof ReviewSectionError) return error.message;
	const message = error instanceof Error ? error.message : "";
	if (/keine Antwort des Graph-Chats/i.test(message)) return "Der Graph-Chat hat keine gültige Antwort geliefert.";
	return reviewProblem(error).text;
}

const stale = "Der Graph hat sich geändert. Starte die Prüfung erneut.";
const problem = (error: string, status = 409) => Response.json({ error }, { status });

function status(runs: ReviewRun[]) {
	const last = runs.at(-1);
	const review = registry.__lhGraphReview;
	if (review?.job.phase === "ready" && (review.job.suggestions.length || review.preview) && review.revision !== graphContentRevision()) {
		review.job = { ...review.job, phase: "failed", error: stale, suggestions: [] };
	}
	const result: ReviewStatus = { job: review?.job };
	if (last) result.last = { id: last.id, createdAt: last.createdAt, level: last.level, count: last.operations.length };
	return Response.json(result);
}

function write(runs: ReviewRun[], changed: ReviewRun["operations"]) {
	// A rename can change an implicit topic match. Only a source heading
	// is guaranteed to have no spatial effect.
	graphStore.writeReviews(runs);
	if (changed.some(op => op.kind !== "title")) return settleGraphLayout(graphStore, chatStore)
		.catch(err => console.warn("Graph layout could not be refreshed", err));
}

// Both decisions belong to one undo step. Persist only graph operations.
function save(runs: ReviewRun[], job: Job, suggestions: ReviewSuggestion[], extra: ReviewRun["operations"] = []) {
	const operations: ReviewRun["operations"] = [...extra, ...suggestions.map(({ reason: _reason, clear, ...op }) => {
		if ("members" in op || "premises" in op || op.kind === "link" || op.kind === "unlink") op.decidedBy = job.chat ? "manual" : clear ? "automatic" : "confirmed";
		return op;
	})];
	if (!operations.length) return;
	const last = runs.at(-1);
	if (last?.id === job.id) last.operations.push(...operations);
	else runs.push({ id: job.id, ...(job.chat && { chat: true as const }), level: job.level, createdAt: new Date().toISOString(), operations });
	return write(runs, operations);
}

export async function graphReviewRequest(request: Request, execute = analyze) {
	const body = request.method === "GET" ? null : await request.json().catch(() => null);
	try {
		// Validate and write reviews synchronously before awaiting layout.
		const runs = graphStore.readReviews();
		const current = registry.__lhGraphReview ??= restoreReview();
		if (request.method === "GET") return status(runs);
		if (!body || typeof body !== "object") return problem("Ungültige Anfrage.", 400);
		const { action, level, id, indices } = body;
		let selection: ChatSettings = {};
		if (action === "start" || action === "resume") {
			const parsed = parseSettingsBody({ model: body.model, thinkingLevel: body.thinkingLevel });
			if (!parsed.ok || parsed.settings.model?.provider === ANTIGRAVITY_PROVIDER) return problem("Ungültiges Modell für die Graphprüfung.", 400);
			if (parsed.settings.thinkingLevel !== undefined && !THINKING_LEVELS.includes(parsed.settings.thinkingLevel)) {
				return problem("Ungültige Denkstufe.", 400);
			}
			selection = parsed.settings;
		}
		if (action === "start") {
			if (level !== "quick" && level !== "normal" && level !== "deep") return problem("Ungültige Prüftiefe.", 400);
			const messages: unknown = body.messages;
			if (messages !== undefined && (!Array.isArray(messages) || !messages.length || messages.length > 9 ||
				messages.some(m => typeof m !== "string" || !m.trim() || m.length > 2400))) return problem("Ungültiger Graph-Chat.", 400);
			if (current && !(messages && current.job.chat && current.job.id === id && current.job.phase !== "running")) return problem("Es gibt bereits eine Prüfung. Lade den Stand erneut.");
			const input = reviewInput();
			if (!input.graph.nodes.length) return problem("Der Graph enthält noch keine Aussagen.");
			const review: Review = {
				job: { id: randomUUID(), level, phase: "running", done: 0, total: 0, tokens: 0, suggestions: [] },
				selection, completed: messages ? undefined : [],
				controller: new AbortController(), revision: graphContentRevision(), sourceSubjects: input.sourceSubjects,
			};
			if (Array.isArray(messages)) {
				review.conversation = graphConversation(input.view, messages);
				review.job.chat = { question: messages.at(-1) };
			}
			registry.__lhGraphReview = review;
			void run(review, input, execute);
			return status(runs);
		}
		if (typeof id !== "string") return problem("Prüfung fehlt.", 400);
		if (action === "undo") {
			const last = runs.at(-1);
			if ((current && current.job.id !== id) || !last || id !== last.id) return problem("Lade den aktuellen Stand, bevor du den Durchlauf rückgängig machst.");
			if (current?.completed) discardCheckpoint();
			const layout = write(runs.slice(0, -1), last.operations);
			delete registry.__lhGraphReview;
			await layout;
			return status(runs.slice(0, -1));
		}
		if (!current || current.job.id !== id) return problem("Prüfung nicht mehr verfügbar. Lade den Stand erneut.");
		if (action === "resume") {
			const { job } = current;
			if (job.phase !== "failed" || !job.canResume) return problem("Keine unterbrochene Prüfung verfügbar.");
			const input = reviewInput();
			if (current.revision !== graphContentRevision() || !isDeepStrictEqual(current.sourceSubjects, input.sourceSubjects)) return problem(stale);
			if (body.switchModel === true || selection.model) current.selection = selection;
			job.phase = "running";
			delete job.canResume;
			delete job.error;
			void run(current, input, execute);
			return status(runs);
		}
		// Completion may win the race with a click on "cancel". Show the
		// applied changes and undo action instead of discarding the receipt.
		if (action === "cancel" && current.job.applied?.length) return status(runs);
		if (action === "cancel" || action === "dismiss") {
			if (current.completed) discardCheckpoint();
			current.controller.abort();
			delete registry.__lhGraphReview;
			return status(runs);
		}
		if (action !== "apply") return problem("Unbekannte Aktion.", 400);
		const { job } = current;
		if (job.phase !== "ready") return problem("Keine Vorschau verfügbar.");
		if (current.revision !== graphContentRevision()) return problem(stale);
		if (!Array.isArray(indices) || (!indices.length && !current.preview) || indices.some(i => !Number.isInteger(i) || i < 0 || i >= job.suggestions.length)) {
			return problem("Ungültige Auswahl.", 400);
		}
		const selected = new Set(indices);
		const proposals = job.suggestions.filter((_, i) => selected.has(i));
		const { view, graph, clusters, sourceSubjects } = reviewInput();
		// Moving a chat between subjects leaves the graph ledgers untouched.
		if ((current.preview || proposals.some(op => op.kind === "group" || op.kind === "ungroup" || op.kind === "assign")) && !isDeepStrictEqual(current.sourceSubjects, sourceSubjects)) return problem(stale);
		const proposedSubjects = { ...sourceSubjects };
		if (current.preview) applySubjectPlacements(proposedSubjects, current.preview.assignments);
		const subjects = proposals.some(op => op.kind === "assign") ? readSubjectCatalog().subjects : [];
		for (const op of proposals) if (op.kind === "assign" &&
			(!subjects.some(s => s.id === op.subject && s.title === job.labels?.[op.subject]) ||
				(!Object.hasOwn(view.sessions, op.id) && !Object.hasOwn(view.fileSources, op.id)))) return problem(stale);
		const valid = validSuggestions(graph, proposals, clusters, proposedSubjects, new Set(subjects.map(s => s.id)));
		if (valid.length !== proposals.length) return problem("Diese Auswahl ist nicht mehr anwendbar. Prüfe die Vorschläge erneut.");
		const preview = current.preview;
		if (preview) {
			if (preview.revision !== readSubjectCatalog().revision) return problem("Fächer geändert. Bitte den Auftrag erneut senden.");
			if (preview.assignments.some(op => op.kind === "assign" && !Object.hasOwn(view.sessions, op.id) && !Object.hasOwn(view.fileSources, op.id))) return problem(stale);
			if (preview.subjects) {
				const saved = saveSubjectCatalog(preview);
				if (!saved.ok) return problem(saved.error, saved.status);
			}
		}
		let layout;
		try {
			layout = save(runs, job, valid, preview?.assignments);
			if (!job.chat && job.level !== "quick") recordReview(reviewInput());
		}
		catch (error) {
			if (!preview?.subjects) throw error;
			// The catalog has its own atomic write. Retrying must never recreate a subject.
			preview.subjects = undefined;
			preview.revision = readSubjectCatalog().revision;
			return problem("Fachliste gespeichert. Graph konnte nicht gespeichert werden. Übernahme erneut versuchen.", 500);
		}
		delete registry.__lhGraphReview;
		await layout;
		return status(runs);
	} catch {
		return problem("Die Graphprüfung konnte nicht gelesen oder gespeichert werden.", 500);
	}
}
