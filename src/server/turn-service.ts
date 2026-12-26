/**
 * The chat-turn services — one named seam per turn
 * responsibility, extracted from the chat-handler so it composes instead of
 * implementing. Each takes its dependencies explicitly (storage ports, the
 * job runner) — no module here imports an adapter.
 *
 *   persistTurn        — the canonical state write (Wave B: native history;
 *                        id stamping, placeholder filtering, plan-block
 *                        emission, abort-partial persistence)
 *   triggerExtraction  — the graph write channel: fires the extraction
 *                        pipeline (the sole graph writer) once a chat
 *                        crosses the token-budget threshold.
 *
 * Logs are the minimal-observability baseline: one line per failure, tagged
 * [chat <id>] — structured logging lands behind these seams later.
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import type { LhMessage } from "../core/native-messages.ts";
import { newMessageId, pdfResultForHistory } from "../core/native-messages.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { IMAGE_BYTE_BUDGET, type FocusedRead, type PdfFocus } from "../core/pdf-history.ts";
import { basename } from "node:path";
import { activeCompactionOf, keptIndexFor, estimateImageTokens } from "../core/compaction.ts";
import { parseComposerTokens } from "../core/composer-tokens.ts";
import { parsePageSpec } from "../agent/subagents/pdf-ops.ts";
import { pdfImageBudget } from "../agent/tools/local-pdf.ts";
import type { PiEngine } from "../agent/models.ts";
import { isPdfAccess } from "../core/contracts/jobs.ts";
import { QUESTION_TOOLS } from "../core/pending.ts";
import { planBlocksFor } from "../core/plan-blocks.ts";
import { coverageOf, teachingEvidenceMessages } from "../core/coverage.ts";
import type { ChatStore, ChatWriteOptions, GraphStore } from "../core/ports.ts";
import type { ExtractionPipeline } from "../agent/subagents/extraction.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../core/settings.ts";

// Hold originals only from a chat's last completed answer. All chats together
// share the byte limit. An eviction or app restart leaves the normal pdf tool.
const recentPages = new Map<string, { answerId: string; reads: PdfFocus; implicit: boolean; bytes: number }>();

function rememberPages(chatId: string, stamped: LhMessage[], originals: readonly AgentMessage[]) {
	recentPages.delete(chatId);
	const answer = stamped.findLast(m => m.role === "assistant");
	if (answer?.role !== "assistant" || answer.stopReason !== "stop" || answer.provider === ANTIGRAVITY_PROVIDER || !originals.length) return;
	const live = new Map(originals.flatMap(m => m.role === "toolResult" && m.toolName === "pdf" ? [[m.details, m] as const] : []));
	const reads = new Map<string, FocusedRead>();
	let bytes = 0;
	let visualReads = 0;
	let implicit = false;
	for (const m of stamped.toReversed()) {
		if (m.role !== "toolResult" || m.toolName !== "pdf" || m.isError || !isPdfAccess(m.details) || !m.details.coverage.visual.length) continue;
		const { path, edition, coverage } = m.details;
		visualReads++;
		implicit = visualReads === 1 && m.details.pagesRead.length === 1 && coverage.visual.length === 1 &&
			!coverage.cropped?.length && !coverage.deferred?.length && !coverage.missingVisual.length;
		const images = live.get(m.details)?.content.filter(b => b.type === "image");
		if (!images || images.length !== coverage.visual.length || coverage.cropped?.length) continue;
		const cost = images.reduce((sum, image) => sum + image.data.length, 0);
		if (bytes + cost > IMAGE_BYTE_BUDGET) continue;
		reads.set(m.id, { path, edition, pages: coverage.visual, images });
		bytes += cost;
	}
	if (!reads.size) return;
	let total = bytes;
	for (const entry of recentPages.values()) total += entry.bytes;
	for (const [id, entry] of recentPages) {
		if (total <= IMAGE_BYTE_BUDGET) break;
		recentPages.delete(id);
		total -= entry.bytes;
	}
	recentPages.set(chatId, { answerId: answer.id, reads, implicit, bytes });
}

export function followUpPages(chatId: string, messages: readonly LhMessage[], model: PiEngine["model"], text: string,
	stale: ReadonlyMap<string, string>, remainingTokens: () => number): PdfFocus | undefined {
	const recent = recentPages.get(chatId);
	const end = messages.findLastIndex(m => m.role === "assistant");
	const answer = messages[end];
	if (!recent || answer?.role !== "assistant" || answer.id !== recent.answerId ||
		answer.provider !== model.provider || answer.model !== model.id) return;
	const summary = activeCompactionOf(messages);
	const cut = summary ? keptIndexFor(messages, summary) : 0;
	const start = Math.max(cut, messages.slice(0, end).findLastIndex(m => m.role === "user" || (m.role === "assistant" && m.stopReason === "stop")) + 1);
	const turn = messages.slice(start, end + 1);
	// A send_to_user answer may precede the final, empty assistant receipt.
	const tokens = parseComposerTokens(text);
	if (tokens.some(t => t.kind === "citation" && (t.citation.chatId !== chatId || !turn.some(m => m.role === "assistant" && m.id === t.citation.messageId)))) return;
	const reference = tokens.map(t => t.kind === "citation" ? [t.citation.text, t.citation.comment].join(" ") : t.text).join(" ");
	const files = [...new Set(turn.flatMap(m => m.role === "toolResult" && m.toolName === "pdf" && isPdfAccess(m.details) ? [m.details.path] : []))];
	const paths = tokens.flatMap(t => t.kind === "path" ? [t.path] : []);
	if (paths.some(path => !files.includes(path))) return;
	const named = files.filter(path => paths.length ? paths.includes(path) : reference.toLowerCase().includes(basename(path).toLowerCase()));
	if (named.length > 1 || (!named.length && (files.length !== 1 || /\.pdf\b/i.test(reference)))) return;
	const file = named[0] ?? files[0];
	const specs = Array.from(reference.matchAll(/\b(?:seiten?|pages?|[sp]p?\.)\s*(\d+(?:(?:\s*[-–—,]\s*|\s+(?:und|and)\s+)\d+)*)/gi),
		match => match[1]!.replace(/\s+(?:und|and)\s+/gi, ","));
	if (!specs.length && !recent.implicit) return;
	const eligible = new Set(turn.map(m => m.id));
	const selected = new Map<string, FocusedRead>();
	const seen = new Set<number>();
	const budget = pdfImageBudget(model);
	let left = Math.min(remainingTokens(), budget.tokens);
	let bytes = budget.bytes;
	let slots = budget.count;
	for (const [id, read] of recent.reads) {
		if (read.path !== file || !eligible.has(id) || stale.has(id)) continue;
		const max = Math.max(...read.pages);
		const wanted = specs.length ? new Set(specs.flatMap(spec => parsePageSpec(spec, max))) : new Set(read.pages);
		const restored: FocusedRead = { path: read.path, edition: read.edition, pages: [], images: [] };
		for (const [i, page] of read.pages.entries()) {
			if (!wanted.has(page) || seen.has(page) || !slots) continue;
			const image = read.images[i]!;
			const cost = estimateImageTokens(image, model);
			if (cost > left || image.data.length > bytes) continue;
			left -= cost;
			bytes -= image.data.length;
			slots--;
			seen.add(page);
			restored.pages.push(page);
			restored.images.push(image);
		}
		if (restored.pages.length) selected.set(id, restored);
	}
	return selected.size ? selected : undefined;
}

/** Distinguish a failed canonical save from later bookkeeping failures. */
export class TurnPersistenceError extends Error {
	constructor(cause: unknown) {
		super("The reply could not be saved.", { cause });
		this.name = "TurnPersistenceError";
	}
}

/**
 * The canonical state write (Wave B, owner-approved 2026-09-26): append the
 * turn's own messages — the agent loop's native history, provider/model/
 * usage/thinkingSignature stamped by pi itself. Persists even when aborted
 * — the partial transcript (including a pending question's unanswered
 * call) is what makes resume work.
 *
 * - Id stamping: pi messages carry no id; the record's identity needs one
 *   per message (client keys, append-only adoption, the continuation
 *   seam). Minted here, at the single canonical write.
 * - Placeholder filtering: a cleanly-posed question's synthetic
 *   "question posed" result is an in-memory loop device (Wave A's
 *   terminate) — NEVER persisted (fork 1: the record ends at the
 *   unanswered call; the learner's answer arrives as the real tool
 *   result). Errored question calls DO persist — the model's retry
 *   context.
 * - Plan blocks: one frozen snapshot per successful plan_init call,
 *   idempotent (persist replays are safe).
 *
 * Returns the stamped new messages (usage provenance reads them). Throws
 * TurnPersistenceError on failure so the runner can report it before DONE.
 */
export function persistTurn(
	chatStore: ChatStore,
	chatId: string,
	baseCount: number,
	turnMessages: readonly AgentMessage[],
	isAborted: boolean,
	options?: ChatWriteOptions,
): LhMessage[] {
	try {
		const record = chatStore.getChat(chatId);
		if (!record) throw new Error(`Chat not found: ${chatId}`);
		const stamped: LhMessage[] = [];
		// Native ACP verifies its exact transcript on resume. Other providers
		// can discard the pixels at settlement, after the entire tool loop.
		let nativeAcp = false;
		for (const m of turnMessages.slice(baseCount)) {
			if (m.role === "assistant") nativeAcp = m.provider === ANTIGRAVITY_PROVIDER;
			const message = (m.role === "toolResult" && !nativeAcp ? pdfResultForHistory(m) : m) as LhMessage;
			// The placeholder question result: loop device, never a record fact.
			if (
				(message as { role?: string }).role === "toolResult" &&
				(QUESTION_TOOLS as readonly string[]).includes((message as ToolResultMessage).toolName) &&
				!(message as ToolResultMessage).isError
			) {
				continue;
			}
			stamped.push(message.id ? message : ({ ...message, id: newMessageId() } as LhMessage));
		}
		const tree = record.tree;
		const blocks = planBlocksFor(record.messages, stamped, tree, [
			...record.messages,
			...stamped,
		]);
		chatStore.saveMessages(chatId, [...record.messages, ...stamped, ...blocks], options);
		rememberPages(chatId, stamped, isAborted ? [] : turnMessages.slice(baseCount));
		return stamped;
	} catch (err) {
		console.error(`[chat ${chatId}] persist failed:`, err, { isAborted });
		throw new TurnPersistenceError(err);
	}
}

/**
 * The graph write channel (vision §1 construction): the extraction pipeline
 * (extractor → auditor → merger — the sole graph writer) runs ASYNC once a
 * chat's UNCOVERED transcript tokens reach the chunk budget
 * (vision-extraction-coverage.md, 2026-09-15). Coverage reads through the
 * projection (the record is native history; the extraction view stays
 * client-shaped until Wave D). Fire-and-forget — never blocks the turn;
 * failures are logged by the pipeline and leave coverage untouched, so the
 * next trigger (or the manual extract button) re-runs what's left.
 *
 * Deliberately isolated in this one seam — the pipeline is
 * trigger-agnostic. Skipped under tests: scripted chats are fixtures, not
 * knowledge (the pipeline itself is tested directly with mock models).
 */
export function triggerExtraction(
	deps: { chatStore: ChatStore; graphStore: GraphStore },
	extraction: ExtractionPipeline,
	chatId: string,
	chunkTokens: number,
): void {
	if (process.env.NODE_ENV === "test") return;
	try {
		const record = deps.chatStore.getChat(chatId);
		if (!record) return;
		const covered = coverageOf(teachingEvidenceMessages(record), deps.graphStore.readCoverage(), chatId);
		if (covered.uncoveredTokens < chunkTokens) return;
		void extraction.runExtraction(chatId).catch((err) => {
			// BYOK (owner, 2026-09-22) + key presence (provider-key interlude,
			// 2026-09-25): an unconfigured OR keyless write channel SKIPS (the
			// coverage ledger keeps the messages uncovered — the next trigger
			// retries once slots/keys are set); only real failures log.
			if (err instanceof ModelsNotConfiguredError) {
				console.info(`[chat ${chatId}] extraction skipped — ${err.envelope.error} (missing: ${err.envelope.missing.join(", ")})`);
				return;
			}
			if (err instanceof ProviderKeyMissingError) {
				console.info(`[chat ${chatId}] extraction skipped — ${err.envelope.error} (provider: ${err.envelope.provider})`);
				return;
			}
			console.error(`[chat ${chatId}] extraction pipeline failed:`, err);
		});
	} catch (err) {
		console.error(`[chat ${chatId}] extraction trigger failed:`, err);
	}
}
