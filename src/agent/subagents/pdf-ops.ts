import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { documentToMarkdown, pageMarkdown, type PdfPage } from "./pdf-markdown.ts";

/**
 * Shared PDF primitives for direct reading and the vision fallback. Node
 * ports of the four pdf-reader skill scripts (pdf_info / pdf_extract /
 * pdf_search / pdf_render), on the user-chosen hybrid stack:
 *
 * - TEXT (info / extract / search): pdfjs-dist — pure JS, no native deps.
 *   extract and search read pdf-markdown's Markdown, so words and lines
 *   survive (the raw text items glued "lecture" + "Plants").
 * - RENDER: subagents/headless.ts uses the same pdfjs engine with
 *   @napi-rs/canvas (Skia), in-process — no browser needed.
 *
 * The model-independent operations are composed in tools/local-pdf.ts.
 */

export interface PdfPageInfo {
	page: number;
	text_length: number;
	image_count: number;
	vector_graphics?: boolean;
	/** Plain ASCII equations and numeric tables can have zero Unicode math density. */
	layout_sensitive?: boolean;
	/** Fraction of math-flavored chars — the render-this-page signal (port
	 *  of the skill's unicode-range density heuristic). */
	math_density: number;
}

export interface PdfInfo {
	path: string;
	page_count: number;
	/** Mean chars/page — the size class the strategy branches on. */
	mean_text_length: number;
	pages: PdfPageInfo[];
}

/** Load the legacy pdfjs build (runs headless in plain node, no worker). */
async function loadPdfjs() {
	const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
	return pdfjs;
}

/** Standard-font data dir (live-smoke finding 2026-09-19: without it pdfjs
 *  warns and falls back on non-embedded standard fonts — Helvetica, Times…).
 *  The node side takes a plain filesystem path, shared by text and rendering.
 *  pdfjs checks endsWith("/") even on Windows: use a literal trailing slash,
 *  NOT path.sep ("\\" on Windows). Node fs accepts this path on every OS. */
export function standardFontsDir(): string {
	return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", "pdfjs-dist", "standard_fonts") + "/";
}

/** pdfjs's bundled WASM image decoders (jbig2.wasm for JBIG2/CCITT fax
 *  and openjpeg.wasm for JPEG 2000; qcms_bg.wasm lives in the same dir).
 *  Without this dir pdfjs cannot load those decoders in node and paints
 *  the images as nothing, so scanned pages render blank. Same trailing
 *  slash rule as standardFontsDir. */
export function pdfWasmDir(): string {
	return path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "node_modules", "pdfjs-dist", "wasm") + "/";
}

async function openDocument(filePath: string) {
	return openPdfBytes(new Uint8Array(await fs.readFile(filePath)));
}

type PdfLoadingTask = Pick<import("pdfjs-dist/legacy/build/pdf.mjs").PDFDocumentLoadingTask, "promise" | "destroy">;
type PdfTaskLoader = (data: Uint8Array, signal?: AbortSignal) => PdfLoadingTask | Promise<PdfLoadingTask>;

async function loadBytes(data: Uint8Array, signal?: AbortSignal): Promise<PdfLoadingTask> {
	signal?.throwIfAborted();
	const pdfjs = await loadPdfjs();
	signal?.throwIfAborted();
	// The legacy build in plain node runs on a main-thread fake worker (no
	// workerSrc needed); teardown is the loading task's destroy().
	// verbosity 0 = errors only — scanned PDFs (JBIG2 XObjects) otherwise
	// flood the log with per-page warnings (live-smoke finding 2026-09-19).
	return pdfjs.getDocument({ data, standardFontDataUrl: standardFontsDir(), wasmUrl: pdfWasmDir(), verbosity: 0 });
}

/** Open caller-owned bytes (pdfjs may transfer them). The caller owns task destruction. */
export async function openPdfBytes(data: Uint8Array, signal?: AbortSignal, loadTask: PdfTaskLoader = loadBytes) {
	signal?.throwIfAborted();
	const loadingTask = await loadTask(data, signal);
	let destruction: Promise<void> | undefined;
	const destroy = () => destruction ??= Promise.resolve().then(() => loadingTask.destroy()).finally(() => {
		signal?.removeEventListener("abort", onAbort);
	});
	const onAbort = () => { void destroy().catch(() => {}); };
	try {
		// Opening bytes is a cooperative checkpoint. pdfjs's Node fake worker
		// can leave the loading promise pending and reject internally without
		// a handler if destroyed between setup and readiness. Let it settle
		// before destroying, and never expose the opened doc after cancellation.
		const doc = await loadingTask.promise;
		signal?.throwIfAborted();
		signal?.addEventListener("abort", onAbort, { once: true });
		return { doc, task: { destroy } };
	} catch (error) {
		// Failed opens own a loading task too. Cleanup is best effort, without
		// replacing the parse error (or the caller's cancellation reason).
		await destroy().catch(() => {});
		signal?.throwIfAborted();
		throw error;
	}
}

/** Concatenate a page's text items into a body string. */
function itemsToText(items: unknown[]): string {
	let out = "";
	for (const it of items) {
		if (it && typeof it === "object" && "str" in (it as Record<string, unknown>)) {
			const str = (it as { str?: unknown }).str;
			if (typeof str === "string") out += str;
		}
	}
	return out;
}

/** Math-flavored char fraction — the skill's heuristic, verbatim ranges. */
function mathDensity(text: string): number {
	let mathChars = 0;
	for (const c of text) {
		const code = c.codePointAt(0)!;
		if (
			(code >= 0x2200 && code <= 0x22ff) || // Mathematical Operators
			(code >= 0x2100 && code <= 0x214f) || // Letterlike Symbols
			(code >= 0x2190 && code <= 0x21ff) || // Arrows
			(code >= 0x27c0 && code <= 0x27ef) || // Misc Mathematical Symbols-A
			(code >= 0x2980 && code <= 0x29ff) || // Misc Mathematical Symbols-B
			(code >= 0x2a00 && code <= 0x2aff) || // Supplemental Mathematical Operators
			(code >= 0x0370 && code <= 0x03ff) || // Greek
			(code >= 0x1d400 && code <= 0x1d7ff) || // Mathematical Alphanumeric Symbols
			"∫∑∏√∂∇∞≈≠≤≥±×÷∈∉⊂⊃∪∩∧∨¬∀∃∅".includes(c)
		) {
			mathChars++;
		}
	}
	return mathChars / Math.max(text.length, 1);
}

/** Cheap validity probe: getDocument resolves only for parseable PDFs —
 *  no page walk, no text extraction (unlike pdfInfo). The reader's upfront
 *  unreadable-source gate; garbage files throw pdfjs's precise error. */
export async function pdfProbe(filePath: string): Promise<number> {
	const { task, doc } = await openDocument(filePath);
	const count = doc.numPages;
	await task.destroy();
	return count;
}

/** Only inspect the requested page when choosing what to show with its text. */
export async function pdfPageInfo(page: PDFPageProxy): Promise<PdfPageInfo> {
	const { OPS } = await loadPdfjs();
	const content = await page.getTextContent();
	const text = itemsToText(content.items);
	const ops = await page.getOperatorList();
	let imageCount = 0;
	let paths = 0;
	for (const fn of ops.fnArray) {
		if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) imageCount++;
		if (fn === OPS.constructPath || fn === OPS.beginAnnotation) paths++;
	}
	return {
		page: page.pageNumber,
		text_length: text.length,
		image_count: imageCount,
		// A single filled box may carry the answer on an otherwise plain page.
		vector_graphics: paths > 0,
		layout_sensitive: text.includes("=") || content.items.filter(item =>
			"str" in item && /^[-−+]?\d*[.,]?\d+$/.test(item.str.trim())).length >= 12,
		math_density: Math.round(mathDensity(text) * 10000) / 10000,
	};
}

export function pdfPageNeedsImage(page: PdfPageInfo): boolean {
	return !page.text_length || page.image_count > 0 || !!page.vector_graphics ||
		!!page.layout_sensitive || page.math_density >= 0.03;
}

/** pdf_info: page count + per-page triage signals. */
export async function pdfInfo(filePath: string): Promise<PdfInfo> {
	const { doc, task } = await openDocument(filePath);
	try {
		const pages: PdfPageInfo[] = [];
		let totalText = 0;
		for (let i = 1; i <= doc.numPages; i++) {
			const info = await pdfPageInfo(await doc.getPage(i));
			totalText += info.text_length;
			pages.push(info);
		}
		return {
			path: filePath,
			page_count: doc.numPages,
			mean_text_length: Math.round(totalText / Math.max(doc.numPages, 1)),
			pages,
		};
	} finally {
		await task.destroy();
	}
}

/** Parse 'all' | '1-5' | '1,3,7' | '3' into a sorted 1-indexed page list.
 * `ignored` collects what selected no page, so callers can report it. */
export function parsePageSpec(spec: string, total: number, ignored: string[] = []): number[] {
	const trimmed = spec.trim().toLowerCase();
	if (trimmed === "all") return Array.from({ length: total }, (_, i) => i + 1);
	const pages = new Set<number>();
	for (const part of spec.split(",")) {
		const p = part.trim();
		if (!p) continue;
		const range = /^(\d+)(?:\s*[-‐‑‒–—―−]\s*(\d+))?$/.exec(p);
		const first = Number(range?.[1]), last = Number(range?.[2] ?? range?.[1]);
		if (!range || first > last) {
			ignored.push(`"${p}" (not a page or range)`);
			continue;
		}
		const outside = (from: number, to: number) => ignored.push(`${from === to ? from : `${from}-${to}`} (outside 1-${total})`);
		if (first < 1) outside(first, Math.min(last, 0));
		if (last > total) outside(Math.max(first, total + 1), last);
		for (let pg = Math.max(1, first); pg <= Math.min(total, last); pg++) pages.add(pg);
	}
	return [...pages].sort((a, b) => a - b);
}

export type PdfConversion =
	| { kind: "converted"; pages: PdfPage[]; visualPages?: number[] }
	| { kind: "too-long"; pageCount: number }
	/** Broken, encrypted, or not a PDF at all: pdfjs could not read it. */
	| { kind: "unreadable" };

function isAbortError(error: unknown): boolean {
	return error instanceof Error && error.name === "AbortError";
}

/** Server-internal loading-task seam for lifecycle tests, not a plugin capability.
 * Both injected and default loaders use the same conversion and cleanup path. */
export function createPdfConverter(loadTask: PdfTaskLoader = loadBytes) {
	return async (data: Uint8Array, maxPages: number, options?: { signal?: AbortSignal; visuals?: boolean }): Promise<PdfConversion> => {
		const signal = options?.signal;
		let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
		let result: PdfConversion | undefined;
		let failure: unknown;
		try {
			opened = await openPdfBytes(data, signal, loadTask);
			signal?.throwIfAborted();
			result = opened.doc.numPages > maxPages
				? { kind: "too-long", pageCount: opened.doc.numPages }
				: { kind: "converted", pages: await documentToMarkdown(opened.doc, undefined, signal) };
			if (result.kind === "converted" && options?.visuals) {
				const visualPages: number[] = [];
				for (const { number, kind } of result.pages) {
					signal?.throwIfAborted();
					const info = await pdfPageInfo(await opened.doc.getPage(number));
					// A page can contain drawn outlines without any text or bitmap.
					if (kind === "image-only" || info.vector_graphics || info.image_count > 0 ||
						(kind === "text" && pdfPageNeedsImage(info))) visualPages.push(number);
				}
				result.visualPages = visualPages;
			}
		} catch (error) {
			failure = error;
		} finally {
			try {
				await opened?.task.destroy();
			} catch (error) {
				if (!signal?.aborted && !isAbortError(failure)) throw error;
			}
		}
		// Also observe aborts arriving during final teardown. Never disguise
		// cancellation as a corrupt PDF, even when destroy rejects on abort.
		signal?.throwIfAborted();
		if (isAbortError(failure)) throw failure;
		return result ?? { kind: "unreadable" };
	};
}

const defaultPdfConverter = createPdfConverter();

/** An uploaded PDF's pages as Markdown (the notes import's door). The page
 * cap is checked before any page is read. Cancellation is cooperative: pdfjs's
 * Node fake worker cannot interrupt synchronous parsing/formatting. The promise
 * waits for opening/conversion and best-effort destruction, not a hard deadline. */
export async function convertPdf(data: Uint8Array, maxPages: number, options?: { signal?: AbortSignal; visuals?: boolean }): Promise<PdfConversion> {
	return defaultPdfConverter(data, maxPages, options);
}

/** pdf_extract: Markdown of the requested pages, `--- Page N ---` headed. */
export async function pdfExtract(filePath: string, pageSpec: string): Promise<string> {
	const { text, ignored } = await pdfExtractWithPages(filePath, pageSpec);
	return ignored.length ? `${text}\n\n[Ignored in page spec: ${ignored.join(", ")}]` : text;
}

/** Session-independent cached Markdown. Only parse pages missing from this edition. */
export async function pageTextsFor(file: string, requested?: number[], input?: PdfTextCache) {
	const cache = input?.text ?? new Map<number, string>();
	if (requested?.every(n => cache.has(n))) return cache;
	const { doc, task } = input?.doc ? { doc: input.doc, task: undefined } : await openDocument(file);
	try {
		const missing = (requested ?? parsePageSpec("all", doc.numPages)).filter(n => !cache.has(n));
		for (const n of missing) {
			input?.signal?.throwIfAborted();
			cache.set(n, await pageMarkdown(await doc.getPage(n), input?.signal));
		}
		return cache;
	} finally {
		await task?.destroy();
	}
}

export interface PdfTextCache {
	count: number;
	text: Map<number, string>;
	/** Optional call-scoped snapshot. Never retain the PDF.js document in the edition cache. */
	doc?: PDFDocumentProxy;
	signal?: AbortSignal;
}

export async function pdfExtractWithPages(filePath: string, pageSpec: string, limit = Infinity, cache?: PdfTextCache, representation?: (page: number) => Promise<"text" | "image" | "stop">) {
	const ignored: string[] = [];
	const pages = parsePageSpec(pageSpec, cache?.count ?? await pdfProbe(filePath), ignored);
	const pagesRead: number[] = [];
	const pagesShown: number[] = []; // Includes image-only pages whose heading fit the budget.
	if (!pages.length) return { text: "No pages selected — page spec matched nothing.", pagesRead, pagesShown, ignored };
	let text = "";
	let partial: number | undefined;
	// Avoid parsing an entire textbook when only the first few pages will fit.
	for (let start = 0; start < pages.length; start += 8) {
		const batch = pages.slice(start, start + 8);
		const values = await pageTextsFor(filePath, batch, cache);
		for (const n of batch) {
			const mode = await representation?.(n);
			if (mode === "stop") return { text, pagesRead, pagesShown, partial, ignored };
			if (mode === "image") {
				pagesShown.push(n);
				continue;
			}
			const heading = `${text ? "\n" : ""}--- Page ${n} ---\n`;
			const markdown = values.get(n) ?? "";
			const available = Math.max(0, limit - text.length - heading.length);
			const visible = markdown.slice(0, available);
			if (available) {
				text += heading + visible;
				pagesShown.push(n);
			}
			if (visible.trim()) pagesRead.push(n);
			if (markdown.length > available || !available) {
				if (visible.trim()) partial = n;
				text += `\n\n[Output truncated at ${limit} chars — narrow the page spec and extract in smaller batches.]`;
				return { text, pagesRead, pagesShown, partial, ignored };
			}
		}
	}
	return { text, pagesRead, pagesShown, ignored };
}

export interface PdfSearchHit {
	page: number;
	line: number;
	endLine: number;
	terms: string[];
	/** Original lines, even when the match crosses a discretionary line break. */
	context: string;
	/** The terms found only in a variant spelling. */
	tolerant?: string[];
}

interface SearchOptions {
	contextLines?: number;
	literal?: boolean;
	exact?: boolean;
	pages?: number[];
	headings?: readonly { page: number; title: string }[];
}

const mathLetters = /[\u{1d400}-\u{1d7ff}ℎ]/gu;

/** Typst prints variables as mathematical alphabets (𝑢𝑥𝑥, italic h is ℎ).
 * Only these are letters in another style: ℝ or ℒ stay distinct symbols. */
function foldMath(s: string) {
	return s.replace(mathLetters, c => c.normalize("NFKC"));
}

function foldTypography(s: string) {
	return foldMath(s.normalize("NFC")).replace(/[ﬀ-ﬆ]/gu, c => c.normalize("NFKC"))
		.replace(/[’‘]/g, "'").replace(/(?<=\p{L}{2})'(?=\p{L})/gu, "")
		.replace(/[‐‑–]/g, "-").replace(/\u00ad/g, "")
		.replace(/\s+/g, " ").trim();
}

/** Fold typography only for navigation. NFKC on all of the text would turn
 * superscripts and unit symbols into different mathematical expressions. */
export function literalKey(s: string) {
	return foldTypography(s).toLowerCase();
}

/** Spelling variants for terms without a literal hit. Umlauts become ae/oe/ue,
 * never a/o/u, which would turn one word into another. Dots and bars above
 * variables stay, only accents of names and loan words are dropped. */
function looseForm(s: string) {
	return foldTypography(s).normalize("NFD")
		.replace(/([aou])\u0308/gi, "$1e").replace(/ß/g, "ss")
		.replace(/(?<=[aceinou])[\u0300-\u0303\u0327]|(?<=[ei])\u0308/gi, "")
		.normalize("NFC");
}

function literalPattern(term: string) {
	const key = literalKey(term);
	return key ? new RegExp(escapeRegex(key), "gu") : undefined;
}

function escapeRegex(s: string) {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One pattern for the variant spellings of a term. Words may be hyphenated,
 * or written apart where the term separates them. Punctuation and brackets may
 * be spaced. A formula such as e^At keeps its case. */
function variantPattern(term: string) {
	const formula = /[_^]/.test(term);
	const parts = looseForm(formula ? term.replace(/[_^{}]/g, "") : term).split(/[\s-]+/).filter(Boolean);
	if (parts.join("").length < 2) return;
	const glue = (pair: string) => /^\p{L}{2}$/u.test(pair) ? "-?" : /^\p{N}{2}$/u.test(pair) ? "" : "\\s*";
	const source = parts.map(part => Array.from(part).map((c, i, chars) => (i ? glue(chars[i - 1] + c) : "") + escapeRegex(c)).join(""))
		.join("[\\s-]*");
	// T_1 is not T_100.
	return formula ? new RegExp(source + (/\p{N}$/u.test(source) ? "(?!\\p{N})" : ""), "u") : new RegExp(source, "giu");
}

function wholeTerm(text: string, start: number, end: number) {
	const before = text.slice(Math.max(0, start - 2), start);
	const after = text.slice(end, end + 2);
	if (/[\p{L}\p{N}\p{M}_]$/u.test(before) || /^[\p{L}\p{N}\p{M}_]/u.test(after)) return false;
	// A section reference may itself be part of a longer dotted identifier.
	return !(/\d\.$/.test(before) && /^\d/.test(text[start]!)) && !(/\d$/.test(text[end - 1]!) && /^\.\d/.test(after));
}

type LineHits = Map<number, { end: number; terms: Set<string> }>;

function searchMatcher(queries: string[], { literal, exact }: SearchOptions, loose = false) {
	const terms = queries.map(term => {
		try {
			return {
				term,
				formula: loose && /[_^]/.test(term),
				pattern: loose ? variantPattern(term) : literalPattern(term),
				regex: literal ? undefined : new RegExp(term, "i"),
			};
		} catch (err) {
			throw new Error("Invalid regex: " + (err as Error).message);
		}
	});

	// A second matcher may add its hits to those of the first.
	return (lines: string[], hits: LineHits = new Map()) => {
		const mark = (start: number, end: number, term: string) => {
			const hit = hits.get(start) ?? { end, terms: new Set<string>() };
			hit.terms.add(term);
			hit.end = Math.max(end, hit.end);
			hits.set(start, hit);
		};
		if (!literal) {
			for (const [i, line] of lines.entries()) {
				for (const { term, regex } of terms) if (regex!.test(line) || regex!.test(foldMath(line))) mark(i, i, term);
			}
			return hits;
		}

		const rows = lines.map(loose ? looseForm : literalKey);
		// Track only nonempty line starts. A printed end-of-line hyphen may
		// either be discretionary or part of a compound. Try both readings.
		function scan(removeHyphens: boolean) {
			const starts: { offset: number; line: number }[] = [];
			let text = "", hyphenated = false;
			for (const [i, row] of rows.entries()) {
				if (!row) continue;
				if (/\p{L}-$/u.test(text.slice(-3)) && /^\p{L}/u.test(row)) {
					hyphenated = true;
					if (removeHyphens) text = text.slice(0, -1);
				} else if (text && !lines[starts.at(-1)!.line]!.trimEnd().endsWith("\u00ad")) text += " ";
				starts.push({ offset: text.length, line: i });
				text += row;
			}
			for (const { term, formula, pattern } of terms) {
				if (formula || !pattern) continue;
				let row = 0;
				for (const { 0: match, index } of text.matchAll(pattern)) {
					if (exact && !wholeTerm(text, index, index + match.length)) continue;
					while (row + 1 < starts.length && starts[row + 1]!.offset <= index) row++;
					let last = row;
					while (last + 1 < starts.length && starts[last + 1]!.offset < index + match.length) last++;
					mark(starts[row]!.line, starts[last]!.line, term);
				}
			}
			return hyphenated;
		}
		if (scan(false)) scan(true);
		// A formula variant must start at a variable set as math: a_n is not "an".
		for (const { term, formula, pattern } of terms) {
			if (!formula || !pattern) continue;
			for (const [i, line] of lines.entries()) {
				if (!pattern.test(rows[i]!)) continue;
				if ([...line.matchAll(mathLetters)].some(({ index }) => looseForm(line.slice(index)).search(pattern) === 0)) mark(i, i, term);
			}
		}
		return hits;
	};
}

/** Search the selected pages once for all terms. A warm cache may hold many
 * other pages. It never expands the requested scope. */
export async function pdfSearch(
	filePath: string,
	query: string | string[],
	opts: SearchOptions = {},
	cache?: PdfTextCache,
) {
	const queries = Array.isArray(query) ? query : [query];
	const find = searchMatcher(queries, opts);
	const context = opts.contextLines ?? 3;
	const requested = opts.pages ?? (cache && parsePageSpec("all", cache.count));
	const pageTexts = await pageTextsFor(filePath, requested, cache);
	const pages = requested ?? [...pageTexts.keys()].sort((a, b) => a - b);
	const scope = new Set(pages);
	const headings = (opts.headings ?? []).filter(h => scope.has(h.page));
	const titleHits = headings.map(({ title }) => find([title]));
	const pageHits = pages.map(page => {
		cache?.signal?.throwIfAborted();
		return find(pageTexts.get(page)!.split("\n"));
	});
	const found = new Set([...titleHits, ...pageHits].flatMap(map => [...map.values()].flatMap(hit => [...hit.terms])));
	// Variant spellings only for terms that found nothing as written.
	const missing = opts.literal && !opts.exact ? queries.filter(term => !found.has(term)) : [];
	if (missing.length) {
		const retry = searchMatcher(missing, opts, true);
		headings.forEach(({ title }, i) => retry([title], titleHits[i]));
		pages.forEach((page, i) => retry(pageTexts.get(page)!.split("\n"), pageHits[i]));
	}
	const matched = (terms: Set<string>) => {
		const tolerant = missing.filter(term => terms.has(term));
		return { terms: [...terms], ...(tolerant.length ? { tolerant } : {}) };
	};
	const titles = headings.flatMap(({ page, title }, i) => {
		const hit = titleHits[i]!.get(0);
		return hit ? [{ page, title, ...matched(hit.terms) }] : [];
	});
	const hits: PdfSearchHit[] = [];
	for (const [index, page] of pages.entries()) {
		const lines = pageTexts.get(page)!.split("\n");
		for (const [first, { end, terms }] of [...pageHits[index]!].sort(([a], [b]) => a - b)) {
			const start = Math.max(0, first - context);
			const excerpt = lines.slice(start, end + context + 1)
				.map((line, i) => (start + i >= first && start + i <= end ? ">>> " : "   ") + line).join("\n");
			hits.push({ page, line: first + 1, endLine: end + 1, context: excerpt, ...matched(terms) });
		}
	}
	return { hits, titles, pageTexts };
}

/** Where rendered pages land (mirrors the skill's /tmp convention). */
export function renderDir(filePath: string): string {
	// FNV-1a short hash of the absolute path — stable per file, no deps.
	const abs = path.resolve(filePath);
	let h = 0x811c9dc5;
	for (let i = 0; i < abs.length; i++) {
		h ^= abs.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return path.join("/tmp", `lh-pdf-${h.toString(16).padStart(8, "0")}`);
}
