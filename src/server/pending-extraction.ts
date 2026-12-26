import { emit } from "../core/events.ts";
import { pendingNoteIds, readPendingNotes, clearPendingNotes } from "../store/pending-notes.ts";
import { constants } from "node:buffer";
import { connectionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { extractionError, isChatExtractionRunning } from "../agent/subagents/extraction.ts";
import { coverageOf, teachingEvidenceMessages } from "../core/coverage.ts";
import { IDLE_EXTRACTION_HOURS, IDLE_EXTRACTION_MIN_TOKENS } from "../core/settings.ts";
import { readSavedChatsForEvidence } from "../store/chats.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

/** Start after boot and let each pass settle before scheduling another. */
export function schedulePendingExtraction() {
	void resumePendingNotes().catch(error => console.error("[extraction] Cannot restore notes imports:", error));
	const attempted = new Map<string, string>();
	async function sweep() {
		try {
			await extractPendingChats(attempted);
		} catch (error) {
			console.error("[extraction] Could not process pending chats:", error);
		} finally {
			setTimeout(sweep, 30 * 60_000).unref();
		}
	}
	setTimeout(sweep, 5_000).unref();
}

// Only work already admitted before this boot is eligible. A repeated timer
// would mistake currently running imports for interrupted ones.
export async function resumePendingNotes() {
	const ids = pendingNoteIds();
	if (!ids.length) return;
	const { extractionForImport } = await import("./chat-handler.ts");
	for (const id of ids) {
		try {
			const source = stores.graphStore.readSources().find(s => s.id === id);
			if (!source) {
				clearPendingNotes(id);
				continue;
			}
			const { importedAt, chunks, pdf, comment, settings } = readPendingNotes(id);
			if (source.importedAt !== importedAt) {
				clearPendingNotes(id);
				continue;
			}
			await extractionForImport(settings).importNotes({
				filePath: source.filePath, subject: source.subject, comment, text: "", pdf, resume: { importedAt, chunks },
			});
			emit("sources-changed", {});
		} catch (error) {
			console.error(`[extraction ${id}] Cannot resume notes import:`, error);
		}
	}
}

function automaticBudget() {
	const { graph, agent } = effectiveSettings();
	if (!graph.enabled) return;
	for (const role of ["extractor", "auditor"] as const) {
		const model = agent.models[role];
		if (!model || !connectionBackgroundAllowed(model.provider)) return;
	}
	return graph.extractionChunkTokens;
}

// Process one saved transcript at a time. Remember this sweep's attempts so
// cancelling a catch-up run doesn't restart it on the next timer tick.
export async function extractPendingChats(attempted: Map<string, string>, now = Date.now()) {
	if (!automaticBudget()) return;
	const idleBefore = now - IDLE_EXTRACTION_HOURS * 60 * 60 * 1000;
	const coverage = stores.graphStore.readCoverage();
	for await (const chat of readSavedChatsForEvidence(constants.MAX_STRING_LENGTH, new AbortController().signal)) {
		if (!chat || chat.learningIsolated || attempted.get(chat.id) === chat.updatedAt) continue;
		const { coveredTokens, uncoveredTokens } = coverageOf(teachingEvidenceMessages(chat), coverage, chat.id);
		if (!uncoveredTokens) continue;
		const idle = Date.parse(chat.updatedAt) <= idleBefore;
		const budget = automaticBudget();
		if (!budget) return;
		if (uncoveredTokens < budget && !(idle && coveredTokens + uncoveredTokens >= IDLE_EXTRACTION_MIN_TOKENS)) continue;
		// Load the full chat runtime only for eligible work, then check live state.
		const { extraction } = await import("./chat-handler.ts");
		if (isTurnRunning(chat.id) || isChatExtractionRunning(chat.id) || extractionError(chat.id)) continue;
		if (stores.chatStore.getChat(chat.id)?.updatedAt !== chat.updatedAt) continue;
		const run = await extraction.startExtraction(chat.id);
		if (run.status === "started" || run.status === "cancelled") attempted.set(chat.id, chat.updatedAt);
		if (run.status === "started") await run.done;
	}
}
