import { digest } from "../agent/subjects.ts";
import { cachedCopy } from "../agent/subagents/pdf-index.ts";
import { chunkNotes, noteSections, type NotesPdf } from "../agent/subagents/note-sections.ts";
import { FACTORY_SETTINGS } from "../core/settings.ts";
import type { NotesSource } from "../core/contracts/graph.ts";
import { effectiveSettings } from "./stores.ts";
import { joinPages } from "../agent/subagents/pdf-markdown.ts";
import { convertPdf } from "../agent/subagents/pdf-ops.ts";

const MAX_PDF_PAGES = 1000;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

type NotesFile = { kind: "notes"; text: string; chunks?: string[]; pdfDigest?: string; pdf?: NotesPdf; notice?: string } | { kind: "refused"; error: string };

// Earlier imports lack the budget. Accept a reconstructed split only when
// the entire ordered array, including its boundaries, matches the old digest.
function verifiedChunks(text: string, source: NotesSource) {
	const { sections } = source;
	if (!sections) return source.contentFp === digest(text).slice(0, 16) ? [text] : undefined;
	const budgets = sections.budget ? [sections.budget] : new Set([
		effectiveSettings().graph.extractionChunkTokens, FACTORY_SETTINGS.graph.extractionChunkTokens,
	]);
	for (const budget of budgets) {
		const chunks = chunkNotes(text, budget, sections.visualPages);
		if (chunks.length === sections.count && noteSections(chunks).digest === sections.digest) return chunks;
	}
}

/** Same decoding and PDF conversion for uploads and registered originals.
 * Only reuse a reading copy after checking BOTH the PDF and the imported text. */
export async function readNoteDocument(bytes: Uint8Array, signal?: AbortSignal, source?: NotesSource, forImport = false): Promise<NotesFile> {
	const pdfDigest = PDF_MAGIC.every((byte, i) => bytes[i] === byte) ? digest(bytes) : undefined;
	const mismatch = { kind: "refused" as const, error: "Die Quelle entspricht nicht dem Importstand." };
	if (source?.sections?.pdfDigest && source.sections.pdfDigest !== pdfDigest) return mismatch;
	function accepted(text: string, visualPages: number[] = [], notice?: string): NotesFile {
		const chunks = source && verifiedChunks(text, source);
		if (source && !chunks) return mismatch;
		const pdf = forImport && visualPages.length ? { data: Buffer.from(bytes).toString("base64"), visualPages } : undefined;
		return { kind: "notes", text, chunks, pdfDigest, pdf, notice };
	}
	if (!pdfDigest) {
		if (bytes.subarray(0, 8192).includes(0)) return { kind: "refused", error: "Keine lesbare Textdatei. Exportiere die Datei als PDF oder UTF-8-Text." };
		return accepted(new TextDecoder().decode(bytes));
	}
	if (source && !source.sections?.visualPages?.length) {
		const copy = await cachedCopy(pdfDigest);
		if (copy && copy.text.size <= MAX_PDF_PAGES) {
			const cached = accepted(joinPages([...copy.text].flatMap(([number, markdown]) =>
				markdown ? [{ kind: "text" as const, number, markdown }] : [])));
			if (cached.kind === "notes") return cached;
		}
	}
	const pdf = await convertPdf(forImport ? bytes.slice() : bytes, MAX_PDF_PAGES, { signal, visuals: forImport && !source });
	switch (pdf.kind) {
		case "unreadable":
			return { kind: "refused", error: "PDF konnte nicht geöffnet werden. Prüfe, ob es beschädigt oder geschützt ist." };
		case "too-long":
			return { kind: "refused", error: "Teile das PDF in Dateien mit höchstens 1000 Seiten auf." };
		case "converted": {
			const visualPages = source?.sections?.visualPages ?? pdf.visualPages ?? [];
			const text = joinPages(pdf.pages.map(page => page.kind !== "text" && visualPages.includes(page.number)
				? { kind: "text", number: page.number, markdown: "[Read the original page image.]" }
				: page));
			if (!text) return { kind: "refused", error: "Keine auswertbaren Inhalte im PDF gefunden." };
			const skipped = pdf.pages.filter(page => page.kind === "image-only" && !visualPages.includes(page.number)).map(page => page.number);
			return accepted(text, visualPages, skipped.length
				? `Bildseiten ohne Text im früheren Importstand: ${skipped.join(", ")}. Für eine Bildauswertung starte einen neuen Import.`
				: undefined);
		}
	}
}
