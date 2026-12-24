import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Model, Message, ToolResultMessage, ImageContent } from "@earendil-works/pi-ai";
import { isPdfAccess, pdfPageRanges } from "./contracts/jobs.ts";
import { activeCompactionOf, estimateImageTokens, keptIndexFor } from "./compaction.ts";
import { OMITTED_PDF_IMAGES, pdfResultForHistory, type LhMessage } from "./native-messages.ts";

// Local base64 working-set guard, not a provider limit.
export const IMAGE_BYTE_BUDGET = 30 * 1024 * 1024;
export type PdfFocus = { id: string; path: string; edition: string; page: number; image: ImageContent };

const PDF_INLINE_CHARS = 2_000;

// Archive long raw reads once the answer has settled. Keep the original in
// the record and short lookups and page guides in the conversation. This
// projection stays stable across follow-ups (no moving cache boundary).
function earlierPdf(message: ToolResultMessage): ToolResultMessage {
	const read = message.details;
	if (message.isError || !isPdfAccess(read) || read.action === "info" ||
		!message.content.some(block => block.type === "text" && block.text.length > PDF_INLINE_CHARS)) return pdfResultForHistory(message);
	const { partial, deferred, missingVisual, noText, visual, cropped } = read.coverage;
	const text = [
		`PDF ${read.sourceLabel || read.path.split(/[\\/]/).pop()} · edition ${read.edition} · ${read.action}`,
		read.action === "search" ? `hits on pages ${pdfPageRanges(read.pagesConsulted)}` : `pages ${pdfPageRanges(read.pagesRead)}`,
		visual.length && `previous images: ${pdfPageRanges(visual)}`,
		cropped?.length && `crops: ${pdfPageRanges(cropped)}`,
		partial.length && `partial text: ${pdfPageRanges(partial)}`,
		noText?.length && `no text: ${pdfPageRanges(noText)}`,
		deferred?.length && `images deferred: ${pdfPageRanges(deferred)}`,
		missingVisual.length && `images unavailable: ${pdfPageRanges(missingVisual)}`,
		"Earlier content omitted. Repeat pdf for the original.",
	].filter(Boolean).join(" · ");
	return { ...message, content: [{ type: "text", text }] };
}

/** Preserve IDs and positions for compaction. Never alter live results or saved evidence. */
export function projectPdfHistory<T extends AgentMessage>(messages: readonly T[], staleBriefs?: ReadonlyMap<string, string>, focus?: PdfFocus): T[] {
	const answered = messages.findLastIndex(m => m.role === "assistant" && m.stopReason === "stop" && "id" in m);
	// Receipts before the active cut disappear on replay. Carry their edition
	// warnings on the projected summary only, never on the saved marker.
	const history = messages as readonly AgentMessage[] as readonly LhMessage[];
	const summary = staleBriefs?.size ? activeCompactionOf(history) : null;
	const cut = summary ? keptIndexFor(history, summary) : 0;
	const outdated = new Set<string>();
	return messages.map((message, index) => {
		if (message === summary && outdated.size)
			return { ...summary, content: summary.content + "\n\n[Earlier PDF edition changed or unverified in this summary: " + JSON.stringify([...outdated]) + "]" };
		const direct = message.role === "toolResult" && message.toolName === "pdf";
		if (!direct && !(message.role === "custom" && message.customType === "subagent-steer")) return message;
		const id = (message as { id?: string }).id;
		if (!id) return message; // Live tool results, including across steers.
		const path = staleBriefs?.get(id);
		if (!path) {
			if (!direct) return message;
			if (focus?.id === id && staleBriefs && index < answered && isPdfAccess(message.details) &&
				message.details.path === focus.path && message.details.edition === focus.edition &&
				message.details.coverage.visual[0] === focus.page) {
				// Retain the exact previous prefix for short reads. Long excerpts
				// still collapse to the same page receipt used by compaction.
				const parts = earlierPdf(message).content.filter(b => b.type === "text" && b.text !== OMITTED_PDF_IMAGES);
				return { ...message, content: [...parts, focus.image] };
			}
			return index < answered ? earlierPdf(message) : pdfResultForHistory(message);
		}
		if (index < cut) outdated.add(path.split(/[\\/]/).pop() || path);
		const text = `PDF edition changed or could not be verified: ${path}. This result and earlier answers are unverified. Check the current file with pdf if available. Otherwise flag the missing source.`;
		return message.role === "custom" ? { ...message, content: text } : { ...message, content: [{ type: "text" as const, text }] };
	}) as T[];
}

// Separate the model's context reserve from local limits on working memory.
export const pdfTokenBudget = (model?: { contextWindow?: number }) => (model?.contextWindow || Infinity) / 2;

// Allocate from the newest reads, then send the earliest surviving copy
// of each image. A zoom or a different resolution may show more detail.
export function fitPdfInputs(messages: Message[], limit: number, delivered: WeakMap<object, Set<number>>, byteLimit = Infinity, model?: Model<Api>) {
	let tokens = pdfTokenBudget(model);
	const reads: number[] = [];
	const texts = new Set<string>();
	let slots = limit;
	for (const [index, message] of messages.entries()) {
		if ((message.role !== "toolResult" && message.role !== "user") || typeof message.content === "string") continue;
		const images = message.content.filter(block => block.type === "image");
		if (message.role !== "toolResult" || message.toolName !== "pdf") {
			slots -= images.length;
			for (const image of images) {
				byteLimit -= image.data.length;
				tokens -= estimateImageTokens(image, model);
			}
			continue;
		}
		const body = message.content[0];
		if (body?.type === "text" && body.text.length > PDF_INLINE_CHARS && !message.isError && isPdfAccess(message.details)) {
			if (texts.has(body.text)) {
				const text = `[Identical PDF text already present above. Edition ${message.details.edition}, pages ${pdfPageRanges(message.details.pagesConsulted) || "guide"}.]`;
				messages[index] = { ...message, content: [{ type: "text", text }, ...message.content.slice(1)] };
			} else texts.add(body.text);
		}
		if (images.length) reads.push(index);
	}

	// Do not concatenate base64 strings into keys. Equal pixels on different
	// pages still need separate, unambiguous page labels.
	const kept = new Map<string, Map<string, boolean>>();
	let remaining = slots;
	for (let i = reads.length - 1; i >= 0; i--) {
		const index = reads[i]!;
		const result = messages[index]!;
		if (result.role !== "toolResult") continue;
		const read = result.details;
		const images = result.content.filter(b => b.type === "image");
		if (!isPdfAccess(read) || read.coverage.visual.length !== images.length) {
			const bytes = images.reduce((sum, image) => sum + image.data.length, 0);
			const cost = images.reduce((sum, image) => sum + estimateImageTokens(image, model), 0);
			if (images.length > remaining || bytes > byteLimit || cost > tokens) messages[index] = pdfResultForHistory(result);
			else {
				remaining -= images.length;
				byteLimit -= bytes;
				tokens -= cost;
			}
			continue;
		}
		for (const [position, image] of images.entries()) {
			if (remaining <= 0) break;
			if (image.data.length > byteLimit) continue;
			const key = `${read.edition}:${read.coverage.visual[position]}`;
			const copies = kept.get(key) ?? new Map<string, boolean>();
			if (copies.has(image.data)) continue;
			const cost = estimateImageTokens(image, model);
			if (cost > tokens) continue;
			tokens -= cost;
			copies.set(image.data, false);
			kept.set(key, copies);
			byteLimit -= image.data.length;
			remaining--;
		}
	}
	for (const index of reads) {
		const result = messages[index]!;
		if (result.role !== "toolResult") continue;
		const read = result.details;
		const images = result.content.filter(b => b.type === "image");
		if (!isPdfAccess(read) || read.coverage.visual.length !== images.length) continue;
		const seen = delivered.get(read) ?? new Set<number>();
		const attached: number[] = [], repeated: number[] = [], deferred: number[] = [];
		const fresh = images.filter((image, i) => {
			const page = read.coverage.visual[i]!;
			const key = `${read.edition}:${page}`;
			const copies = kept.get(key);
			if (!copies?.has(image.data)) {
				deferred.push(page);
				return false;
			}
			seen.add(page);
			if (copies.get(image.data)) {
				repeated.push(page);
				return false;
			}
			attached.push(page);
			copies.set(image.data, true);
			return true;
		});
		delivered.set(read, seen);
		if (fresh.length === images.length) continue;
		const text = [
			`Images attached here: ${attached.join(", ") || "none"}.`,
			repeated.length && `Identical images already above for pages ${pdfPageRanges(repeated)}.`,
			deferred.length && `Images deferred for pages ${pdfPageRanges(deferred, "-")}. Continue with pdf render pages="${pdfPageRanges(deferred, "-")}".`,
		].filter(Boolean).join(" ");
		messages[index] = { ...result, content: [...result.content.filter(block => block.type === "text"), { type: "text", text }, ...fresh] };
	}
	return slots;
}
