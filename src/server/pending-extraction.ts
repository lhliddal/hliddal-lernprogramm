import { constants } from "node:buffer";
import { connectionBackgroundAllowed } from "../agent/subscription-connections.ts";
import { extractionError, isChatExtractionRunning } from "../agent/subagents/extraction.ts";
import { coverageOf, teachingEvidenceMessages } from "../core/coverage.ts";
import { IDLE_EXTRACTION_HOURS, IDLE_EXTRACTION_MIN_TOKENS } from "../core/settings.ts";
import { readSavedChatsForEvidence } from "../store/chats.ts";
import { extraction } from "./chat-handler.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { isTurnRunning } from "./turn-liveness.ts";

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
		if (isTurnRunning(chat.id) || isChatExtractionRunning(chat.id) || extractionError(chat.id)) continue;
		const { coveredTokens, uncoveredTokens } = coverageOf(teachingEvidenceMessages(chat), coverage, chat.id);
		if (!uncoveredTokens) continue;
		// The file may have been replaced while reading, or settings changed
		// while a previous chat ran. The pipeline rechecks live coverage.
		const budget = automaticBudget();
		if (!budget) return;
		const idle = Date.parse(chat.updatedAt) <= idleBefore;
		if (uncoveredTokens < budget && !(idle && coveredTokens + uncoveredTokens >= IDLE_EXTRACTION_MIN_TOKENS)) continue;
		if (stores.chatStore.getChat(chat.id)?.updatedAt !== chat.updatedAt) continue;
		const run = await extraction.startExtraction(chat.id);
		if (run.status === "started" || run.status === "cancelled") attempted.set(chat.id, chat.updatedAt);
		if (run.status === "started") await run.done;
	}
}
