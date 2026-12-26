/**
 * POST /api/graph/import — the format-agnostic front door's transport
 * (vision §1, 2026-09-13): raw personal-notes files in, one extraction run
 * per file through the SAME pipeline the sessions use. Multipart form data
 * (field "files"); the pipeline mints a deterministic source id per file
 * path, persists the source record (the file's provenance + the run's usage),
 * and runs
 * extractor → auditor → merger over Markdown and original page images.
 *
 * Only filename extensions listed in lib/notes-import-limits.ts are taken.
 * Among those files, a PDF (spotted by its %PDF- header) is converted to
 * Markdown first. The shared reader selects pages that also need images.
 * Other files are decoded as UTF-8 unless a zero byte in
 * their first 8 KiB causes refusal. This is a binary-file heuristic, not
 * complete text or encoding validation. These refusals, and PDFs with
 * nothing to extract, occur before any source record or model call.
 *
 * Small concurrency cap: the model calls are the slow part, and a burst of
 * 25 simultaneous runs would trip provider rate limits — a 3-wide worker
 * pool keeps the run registry (the dock's status chips) and the ledgers
 * healthy. The dock's chips + graph refetch track progress live through
 * /api/graph/status, as with session runs.
 */
import { stores, extractionStatuses, readNoteDocument, extractionForImport, committedNoteParts, NotesImportError, parseSettingsBody, sourceDirectory, subjects } from "@/src/server";
import { type NotesImportProgress, IMPORT_EXTENSIONS, MAX_IMPORT_BODY_BYTES, MAX_IMPORT_BYTES, UNSUPPORTED_TYPE_MESSAGE, TOO_LARGE, notesPathError } from "@/lib/notes-import-limits.ts";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";
import { noteSourceId } from "@/src/agent/subagents/note-sections.ts";
import {
	ANTIGRAVITY_PROVIDER,
	THINKING_LEVELS,
	emit,
	ModelsNotConfiguredError,
	PROVIDER_KEY_MISSING_CODE,
	ProviderKeyMissingError,
	type EmissionStats,
} from "@/src/core";

export const dynamic = "force-dynamic";

interface ImportResult {
	requestIndex: number;
	outcome: "completed" | "failed" | "partial" | "aborted" | "busy";
	filePath: string;
	ok: boolean;
	stats?: EmissionStats;
	error?: string;
	/** The machine discriminator when ok:false is a config refusal — the
	 * BYOK models refusal (owner, 2026-09-22) or the provider-key refusal
	 * (2026-09-25); the client can open the setup/keys flow off it. */
	code?: "models_not_configured" | (typeof PROVIDER_KEY_MISSING_CODE);
	missing?: string[];
	/** The key-refusal specifics (provider_key_missing only). */
	provider?: string;
	slots?: string[];
	/** Shown beside a completed import (every PDF: scanner text may be wrong). */
	notice?: string;
}

// The latest run per source, including progress committed before a restart.
export async function GET() {
	const sources = stores.graphStore.readSources();
	const parts = committedNoteParts(sources, stores.graphStore.readCheckpoints());
	const active = new Set(extractionStatuses().map(run => run.chatId));
	const history: NotesImportProgress[] = sources.map(s => ({
		filePath: s.filePath, importedAt: s.importedAt, subject: s.subject,
		total: s.sections?.count, done: parts.get(s.id)?.size ?? 0, running: active.has(s.id),
	}));
	return Response.json(history.sort((a, b) => b.importedAt.localeCompare(a.importedAt)));
}

export async function POST(request: Request) {
	let form: FormData;
	try {
		form = await readBoundedFormData(request, MAX_IMPORT_BODY_BYTES);
	} catch (err) {
		const oversized = err instanceof FormBodyLimitError;
		return Response.json({ results: [] as ImportResult[], error: oversized
			? "Upload zu gross. Wähle weniger Dateien aus."
			: "Upload unvollständig. Wähle die Dateien erneut aus." }, { status: oversized ? 413 : 400 });
	}
	const files = form.getAll("files").filter((f): f is File => f instanceof File);
	if (files.reduce((total, file) => total + file.size, 0) > MAX_IMPORT_BYTES) {
		return Response.json({ results: [] as ImportResult[], error: TOO_LARGE }, { status: 413 });
	}
	if (files.length === 0) {
		return Response.json({ results: [] as ImportResult[], error: "Keine Dateien ausgewählt." }, { status: 400 });
	}

	// PR198: folder-relative identity, matched to either browser filename form.
	// Validate every path before conversions, metadata writes, or model calls.
	const suppliedPaths = form.getAll("paths");
	if (suppliedPaths.length > 0 && (suppliedPaths.length !== files.length || suppliedPaths.some((p) => typeof p !== "string"))) {
		return Response.json({ results: [], error: "Ungültige Dateipfade." }, { status: 400 });
	}
	const paths = suppliedPaths.length > 0 ? suppliedPaths as string[] : files.map((f) => f.name);
	for (const [i, file] of files.entries()) {
		const error = notesPathError(paths[i]!, file.name);
		if (error) return Response.json({ results: [], error }, { status: 400 });
	}
	const invalid = () => Response.json({ error: "Ungültige Einstellungen für die Auswertung." }, { status: 400 });
	const raw = form.get("options") ?? "{}";
	if (typeof raw !== "string") return invalid();
	let options: { subject?: unknown; comment?: unknown; continueAt?: unknown };
	try { options = JSON.parse(raw); } catch { return invalid(); }
	const parsed = parseSettingsBody(options);
	if (!parsed.ok) return invalid();
	const { model, thinkingLevel } = parsed.settings;
	if (model && (!model.id.trim() || !model.provider.trim() || model.provider === ANTIGRAVITY_PROVIDER)) return invalid();
	if (thinkingLevel !== undefined && !THINKING_LEVELS.includes(thinkingLevel)) return invalid();
	const { subject, comment, continueAt } = options;
	if (continueAt !== undefined && (typeof continueAt !== "string" || !continueAt || files.length !== 1 || subject !== undefined)) return invalid();
	if (comment !== undefined && typeof comment !== "string") return invalid();
	if (subject !== undefined) {
		const catalog = await subjects().catch(() => null);
		if (!catalog) return Response.json({ error: "Fachliste nicht lesbar." }, { status: 503 });
		if (typeof subject !== "string" || !catalog.some(s => s.id === subject)) {
			return Response.json({ error: "Das gewählte Fach ist nicht verfügbar." }, { status: 400 });
		}
	}
	const extraction = extractionForImport(parsed.settings);
	const results: ImportResult[] = [];
	const queue = files.map((file, requestIndex) => ({ file, requestIndex, filePath: paths[requestIndex]! }));
	const workers = Array.from({ length: Math.min(3, files.length) }, async () => {
		for (;;) {
			const next = queue.shift();
			if (!next) return;
			const { file, requestIndex, filePath } = next;
			try {
				const source = continueAt ? stores.graphStore.readSources().find(s => s.id === noteSourceId(filePath)) : undefined;
				const notes = IMPORT_EXTENSIONS.test(file.name)
					? await readNoteDocument(new Uint8Array(await file.arrayBuffer()), request.signal, source, true)
					: { kind: "refused" as const, error: UNSUPPORTED_TYPE_MESSAGE };
				if (notes.kind === "refused") {
					results.push({ filePath, requestIndex, outcome: "failed", ok: false, error: notes.error });
					continue;
				}
				const stats = await extraction.importNotes({ filePath, text: notes.text, ...(notes.pdfDigest && { pdfDigest: notes.pdfDigest }),
					...(notes.pdf && { pdf: notes.pdf }), subject, ...(continueAt && { continueAt }), comment: comment?.trim() }, () => sourceDirectory.registerImport(filePath));
				results.push({ filePath, requestIndex, outcome: "completed", ok: true, stats, ...(notes.notice ? { notice: notes.notice } : {}) });
			} catch (err) {
				if (err instanceof ModelsNotConfiguredError) {
					results.push({ filePath, ok: false, requestIndex, outcome: "failed", error: err.envelope.error,
						code: "models_not_configured", missing: err.envelope.missing });
				} else if (err instanceof ProviderKeyMissingError) {
					results.push({ filePath, ok: false, requestIndex, outcome: "failed", error: err.envelope.error,
						code: PROVIDER_KEY_MISSING_CODE, provider: err.envelope.provider, slots: err.envelope.slots });
				} else {
					results.push({ filePath, requestIndex, ok: false,
						outcome: err instanceof NotesImportError ? err.outcome : "failed",
						...(err instanceof NotesImportError ? { stats: err.partialStats } : {}),
						error: err instanceof NotesImportError && err.outcome === "partial"
							? `Teilweise ausgewertet. Über den Importverlauf kannst du fehlende Abschnitte fortsetzen.\n${err.message}`
							: err instanceof NotesImportError && err.outcome === "aborted"
								? "Auswertung abgebrochen. Gespeicherte Abschnitte bleiben erhalten."
								: err instanceof Error ? err.message : String(err) });
				}
			} finally { emit("sources-changed", {}); }
		}
	});
	await Promise.all(workers);
	return Response.json({ results });
}
