import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import { activeCompactionOf, keptIndexFor } from "./compaction.ts";
import { isPdfAccess } from "./contracts/jobs.ts";
import type { LhMessage } from "./native-messages.ts";

/** Decision at the start of a user turn. A missing child has no retained exit log. */
export type DialogueReuse = "resumed" | "fresh" | "unavailable" | "not-ready" | "compacted"
	| "session-changed" | "scope-changed" | "configuration-changed" | "history-changed" | "budget";

/** App projection, before provider caching, native continuation or serialization.
 * Persist counts only. No prompt, file names, images or per-message shadow log. */
export interface ContextMetrics {
	version: 1;
	trigger: "automatic" | "interactive";
	mode: string;
	references?: string;
	thresholdTokens: number;
	projections: number;
	/** On resume only the new user input is sent. Projection sizes describe fallback replay. */
	claudeReuse?: DialogueReuse;
	/** Earlier records only reported successful continuation. */
	claudeResumed?: true;
	first: {
		messages: number;
		systemChars: number;
		toolChars: number;
		pdfChars: number;
		pdfImages: number;
		previousPdfImages: number;
		archivedPdfChars: number;
		compactedMessages: number;
		stalePdfReads: number;
	};
	peakPdfImages: number;
	peakPdfBase64Chars: number;
	peakPdfChars: number;
}

type Settings = Pick<ContextMetrics, "trigger" | "mode" | "references" | "thresholdTokens">;

/** One instance per handler invocation, including all its tool rounds. */
export function contextMeter(settings: Settings) {
	let value: ContextMetrics | undefined;
	return {
		get result() { return value; },
		observe(raw: readonly AgentMessage[], projected: readonly Message[], stale?: ReadonlyMap<string, string>) {
			let pdfImages = 0, encoded = 0, pdfChars = 0, toolChars = 0, systemChars = 0;
			const receipts = !value ? new Map<unknown, number>() : undefined;
			for (const m of projected) {
				if (m.role === "system") {
					if (value) continue;
					systemChars += typeof m.content === "string" ? m.content.length : m.content.reduce((n, b) => n + b.text.length, 0);
					for (const section of Object.values(m.sections ?? {})) systemChars += section?.length ?? 0;
					continue;
				}
				if (m.role !== "toolResult") continue;
				const pdf = m.toolName === "pdf";
				if (!pdf && value) continue;
				let chars = 0;
				for (const b of m.content) {
					if (b.type === "text") chars += b.text.length;
					else if (pdf && b.type === "image") { pdfImages++; encoded += b.data.length; }
				}
				toolChars += chars;
				if (pdf) {
					pdfChars += chars;
					// The replay can narrow visual coverage while keeping the original read-page list.
					if (isPdfAccess(m.details)) receipts?.set(m.details.pagesRead, chars);
				}
			}
			if (!value) {
				const history = raw as readonly LhMessage[];
				const cut = activeCompactionOf(history);
				const kept = cut ? keptIndexFor(history, cut) : 0;
				let archivedPdfChars = 0, stalePdfReads = 0, previousPdfImages = 0;
				for (const m of history) {
					if (m.role !== "toolResult" || m.toolName !== "pdf" || !isPdfAccess(m.details)) continue;
					if (stale?.has(m.id)) { stalePdfReads++; continue; }
					previousPdfImages += m.details.coverage.visual.length;
					const keptChars = receipts?.get(m.details.pagesRead);
					if (keptChars === undefined) continue; // Excluded by an earlier cut.
					const before = m.content.reduce((n, b) => n + (b.type === "text" ? b.text.length : 0), 0);
					archivedPdfChars += Math.max(0, before - keptChars);
				}
				value = { version: 1, ...settings, projections: 0,
					first: { messages: projected.length, systemChars, toolChars, pdfChars, pdfImages, previousPdfImages,
						archivedPdfChars, compactedMessages: Math.max(0, kept - (raw[0]?.role === "system" ? 1 : 0)), stalePdfReads },
					peakPdfImages: 0, peakPdfBase64Chars: 0, peakPdfChars: 0 };
			}
			value.projections++;
			value.peakPdfImages = Math.max(value.peakPdfImages, pdfImages);
			value.peakPdfBase64Chars = Math.max(value.peakPdfBase64Chars, encoded);
			value.peakPdfChars = Math.max(value.peakPdfChars, pdfChars);
		},
	};
}
