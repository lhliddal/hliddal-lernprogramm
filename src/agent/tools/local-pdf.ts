import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Tool } from "@earendil-works/pi-ai";
import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { Type, type Static } from "typebox";
import { pdfPageRanges, type PdfAccess } from "../../core/contracts/jobs.ts";
import { IMAGE_BYTE_BUDGET, pdfTokenBudget } from "../../core/pdf-history.ts";
import { DEFAULT_COMPACTION_THRESHOLD_TOKENS, ESTIMATED_IMAGE_TOKENS, estimateImageTokens } from "../../core/compaction.ts";
import { processImage } from "../image-processing/index.ts";
import { serverExecute } from "../tool-execute.ts";
import { digest } from "../subjects.ts";
import { headlessOverride, renderOpenPdfPage, type HeadlessApi } from "../subagents/headless.ts";
import type { TypstSection } from "../subagents/pdf-index.ts";
import { literalKey, openPdfBytes, pageTextsFor, parsePageSpec, pdfExtractWithPages, pdfPageInfo, pdfPageNeedsImage, pdfSearch } from "../subagents/pdf-ops.ts";
import { distributed, pdfSource } from "../subagents/pdf-source.ts";
import { resolveSourcePath } from "./fs-shared.ts";
import type { ReadModel } from "./read.ts";

const pages = Type.String({ minLength: 1, description: "1-based PDF pages, e.g. 3, 1-4, 2,7 or all." });
const keys = Type.Optional(Type.Array(Type.String(), { maxItems: 12, description: "Table first-column values in the printed units." }));
const dpi = Type.Optional(Type.Integer({ minimum: 72, maximum: 300 }));
const crop = Type.Optional(Type.Object({
	x: Type.Number({ minimum: 0, maximum: 1 }), y: Type.Number({ minimum: 0, maximum: 1 }),
	width: Type.Number({ exclusiveMinimum: 0, maximum: 1 }), height: Type.Number({ exclusiveMinimum: 0, maximum: 1 }),
}, { description: "Zoom on one page. Fractions from top left, x + width and y + height must fit in 1." }));
const query = Type.Optional(Type.String({ minLength: 1, description: "Search term or section of interest." }));
const queries = Type.Optional(Type.Array(Type.String({ minLength: 1 }), { minItems: 1, description: "Find any of these terms in one pass." }));
const literal = Type.Optional(Type.Boolean({ description: "Literal search (default), false for regex." }));
const exact = Type.Optional(Type.Boolean({ description: "Whole words or identifiers, e.g. Q1 excludes Q10. Literal only." }));
const offset = Type.Optional(Type.Integer({ minimum: 0, description: "Continue info or search from the returned offset." }));
const images = Type.Optional(Type.Boolean({ description: "extract: automatic selects text for prose, originals for visual pages. true requests both, false requests text only." }));
const typst = Type.Optional(Type.Boolean({ description: "extract: include matching verified Typst notation if available (default automatic)." }));
const context_lines = Type.Optional(Type.Integer({ minimum: 0, maximum: 8 }));
const selection = { pages: Type.Optional(pages), query, queries, literal, exact };
const localPdfInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Assigned @source key or local PDF path." }),
	action: Type.Union([Type.Literal("info"), Type.Literal("search"), Type.Literal("extract"), Type.Literal("render")]),
	...selection, offset, context_lines, keys, crop, dpi, images, typst,
});
type PdfArgs = Omit<Static<typeof localPdfInput>, "action" | "path">;
// Output limits only. Page selection and rendering do not depend on the
// amount of extractable text behind an image.
const TEXT_LIMIT = 24_000;
const NOTATION_LIMIT = 8_000;
type PdfModel = ReadModel & { contextWindow?: number; id?: string; provider?: string };

// Local working set, not a provider guarantee. Leave space for the conversation
// and output, even for thousands of tiny highly compressible pages.
export function pdfImageBudget(model?: PdfModel) {
	const limits = model?.inputLimits;
	const slots = Math.floor(DEFAULT_COMPACTION_THRESHOLD_TOKENS / (2 * ESTIMATED_IMAGE_TOKENS));
	return {
		count: Math.min(slots, limits?.images?.maxPerRequest ?? Infinity),
		workPages: slots,
		tokens: pdfTokenBudget(model),
		// Allow framing and text in models with a serialized request limit.
		bytes: Math.min(IMAGE_BYTE_BUDGET, Math.floor((limits?.maxRequestBytes ?? Infinity) * 0.9)),
	};
}

function pageRenderOptions(model: PdfModel | undefined, dpi: number, crop?: PdfArgs["crop"]) {
	const resize = model?.inputLimits?.images?.resize;
	const rawFit = Math.max(resize?.maxWidth ?? 2000, resize?.maxHeight ?? 2000);
	const fitLongSide = Number.isFinite(rawFit) && rawFit > 0 ? Math.min(2048, rawFit) : 2000;
	return { dpi, fitLongSide, ...(crop ? { crop } : {}) };
}

async function preparePageImage(png: Buffer, model?: PdfModel) {
	const image = await processImage(png, "image/png", { resizeOptions: model?.inputLimits?.images?.resize });
	if (!image.ok) throw new Error(image.message);
	return { ...image, cost: estimateImageTokens(image, model) };
}

export function pdfImageSlots(model: PdfModel) {
	return model.input.includes("image") ? Math.min(pdfImageBudget(model).count, model.inputLimits?.images?.maxPerMessage ?? Infinity) : 0;
}

/** Render and prepare a single original page within the same limits as chat. */
export async function readPdfPageImage(page: PDFPageProxy, model: PdfModel, signal?: AbortSignal): Promise<RenderedPage> {
	const budget = pdfImageBudget(model);
	if (pdfImageSlots(model) < 1) {
		throw new Error("Das gewählte Extraktionsmodell unterstützt keine Seitenbilder.");
	}
	const image = await preparePageImage(await renderOpenPdfPage(page, pageRenderOptions(model, 200), signal), model);
	signal?.throwIfAborted();
	if (image.cost > budget.tokens || image.data.length > budget.bytes) throw new Error("Das Seitenbild überschreitet das Bildlimit des Extraktionsmodells.");
	return { page: page.pageNumber, data: image.data, mimeType: image.mimeType };
}

/** The fallback reader already has a fixed source. Both providers use the same operations. */
export function createPdfTools(_pdfPath: string): Record<string, Tool> {
	return {
		pdf_info: { name: "pdf_info", description: "Page guide, optionally for a range.", parameters: Type.Object({ pages: selection.pages, query, offset }) },
		pdf_extract: { name: "pdf_extract", description: "Read pages by number or query.", parameters: Type.Object({ ...selection, keys, images, typst, dpi }) },
		pdf_render: { name: "pdf_render", description: "Original images by page range or focused query.", parameters: Type.Object({ ...selection, dpi, crop }) },
		pdf_search: { name: "pdf_search", description: "Find query or queries with original lines.", parameters: Type.Object({ ...selection, context_lines, offset }) },
	};
}

export type RenderedPage = { page: number; data: string; mimeType: string };

type PdfOptions = {
	selection?: PdfAccess["selection"];
	isolated?: boolean;
	abortSignal?: AbortSignal;
	headless?: HeadlessApi;
	remainingImageBytes?: () => number;
	remainingImageTokens?: () => number;
	takeImageSlots?: (keys: readonly string[]) => number;
	onActivity?: (line: string) => void;
};

const sorted = (values: Set<number>) => [...values].sort((a, b) => a - b);
const termsOf = (args: PdfArgs) => [...new Set([args.query ?? "", ...args.queries ?? []].map(term => term.trim()).filter(Boolean))];

/** Never split a list at an arbitrary character and lose the next entry.
 * The offset counts complete entries in the same selection and edition. */
function windowed<T>(items: T[], offset: number, limit: number, describe: (item: T) => string, max = Infinity) {
	const lines: string[] = [];
	let remaining = limit;
	for (const item of items.slice(offset, offset + max)) {
		const line = describe(item);
		if (line.length > remaining && lines.length) break;
		lines.push(line.length > remaining ? line.slice(0, remaining) + " [excerpt truncated]" : line);
		remaining -= line.length + 1;
	}
	const next = offset + lines.length;
	return { lines, next: next < items.length ? next : undefined };
}

/** Rank across the selection before spending the notation budget. Keep
 * original lines around a hit even if its section is longer than the budget. */
function notation(sections: TypstSection[], terms: string[], automatic: boolean) {
	const queries = terms.map(literalKey).filter(Boolean);
	if (automatic && sections.length > 1 && !queries.length) return [];
	const words = [...new Set(queries.flatMap(q => q.match(/\p{L}{4,}/gu) ?? []))];
	const requested = new Set(queries.flatMap(q => [...q.matchAll(/(?:^|\b(?:kapitel|abschnitt|kap\.|section|chapter)|§)\s*(\d+(?:\.\d+)+)\b/g)].map(m => m[1])));
	const ranked = sections.map(section => {
		const title = literalKey(section.title);
		const tags = section.keywords.map(literalKey);
		const lines = section.text.split("\n");
		const target = queries.length ? lines.findIndex(line => {
			const text = literalKey(line);
			return queries.some(q => text.includes(q));
		}) : -1;
		const score = requested.has(section.number) || queries.includes(section.number) ? 4
			: queries.some(q => title.includes(q) || tags.includes(q)) ? 3
			: target >= 0 ? 2 : words.some(w => title.includes(w) || tags.includes(w)) ? 1 : 0;
		return { section, lines, target, score };
	}).sort((a, b) => b.score - a.score);
	if (automatic && ranked.length > 1 && !ranked[0]?.score) return [];
	const focused = automatic && ranked[0]?.score;
	let top = ranked.filter(item => item.score && item.score === ranked[0]?.score).length;
	let budget = NOTATION_LIMIT;
	const results: { page: number; value: string }[] = [];
	for (const { section, lines, target, score } of ranked) {
		if ((focused && !score) || budget <= 0) break;
		const { page, number, title } = section;
		const share = top ? Math.floor(budget / top--) : budget;
		let value = section.text;
		if (value.length > share) {
			const line = lines[target]?.toLowerCase() ?? "";
			const hit = queries.map(q => line.indexOf(q)).find(index => index >= 0) ?? 0;
			const pos = (target > 0 ? lines.slice(0, target).join("\n").length + 1 : 0) + hit;
			const start = Math.max(0, Math.min(pos - Math.floor(share / 3), value.length - share));
			value = "[excerpt] " + value.slice(start, start + share);
		}
		results.push({ page, value: "Verified Typst notation for " + number + " " + title + " (section starts on p. " + page + ", check extent on PDF):\n" + value });
		budget -= value.length;
	}
	return results;
}

/** One snapshot for text, images and edition. Only the text cache outlives the read. */
export async function openLocalPdf(path: string, model: PdfModel | undefined, opts: PdfOptions = {}, question = "") {
	const signal = opts.abortSignal;
	signal?.throwIfAborted();
	const file = await stat(path);
	if (!file.isFile()) throw new Error("not a regular file");
	if (!file.size) throw new Error("file is empty");
	const bytes = await readFile(path, { signal });
	const key = digest(bytes);
	const { doc, task } = await openPdfBytes(new Uint8Array(bytes), signal);
	const total = doc.numPages;
	const budget = pdfImageBudget(model);
	const capacity = Math.min(budget.count, model?.inputLimits?.images?.maxPerMessage ?? Infinity);
	const source = await pdfSource(path, total, !!opts.isolated, question, key, doc, signal).catch(async error => {
		await task.destroy();
		throw error;
	});
	const cache = { ...source.edition, doc, signal };
	const text = new Set<number>();
	const visual = new Set<number>();
	const partial = new Set<number>();
	const typst = new Set<number>();
	const missing = new Set<number>();
	const deferred = new Set<number>();
	const cropped = new Set<number>();
	const noText = new Set<number>();
	const fullPageDpi = new Map<number, number>();
	const read = new Set<number>();
	const consulted = new Set<number>();
	const stats = opts.selection;
	let needsPage = false;

	function evidence(): Omit<PdfAccess, "action"> {
		return {
			path, edition: source.stamp, ...(source.label ? { sourceLabel: source.label } : {}),
			pagesRead: sorted(read), pagesConsulted: sorted(consulted),
			coverage: {
				total, text: sorted(text), visual: sorted(visual), partial: sorted(partial), typst: sorted(typst),
				missingVisual: sorted(missing), ...(deferred.size ? { deferred: sorted(deferred) } : {}),
				...(cropped.size ? { cropped: sorted(cropped) } : {}),
				...(noText.size ? { noText: sorted(noText) } : {}),
			},
		};
	}

	async function needsImage(n: number) {
		if (source.kind === "tables" || source.kind === "typst" || typst.has(n) || !cache.text.get(n)?.trim()) return true;
		return pdfPageNeedsImage(await pdfPageInfo(await doc.getPage(n)));
	}

	async function render(wanted: number[], { dpi = 200, crop }: PdfArgs, lines: string[], images: RenderedPage[]) {
		if (!crop) {
			const fresh = wanted.filter(n => (fullPageDpi.get(n) ?? 0) < dpi);
			if (fresh.length < wanted.length) lines.push("Full-page images already provided at this or higher resolution are not repeated.");
			wanted = fresh;
		}
		if (!wanted.length) return;
		const limits = model?.inputLimits?.images;
		let cap = capacity;
		if ((model && !model.input.includes("image")) || cap <= 0) {
			for (const n of wanted) missing.add(n);
			lines.push("Current model cannot receive images for pages " + wanted.join(", ") + ".");
			return;
		}
		cap = opts.takeImageSlots?.(wanted.slice(0, cap).map(n => JSON.stringify([key, n, dpi, crop]))) ?? cap;
		function defer(pending: number[], reason: string) {
			for (const n of pending) deferred.add(n);
			const pages = pdfPageRanges(pending, "-");
			lines.push("Images deferred for pages " + pages + ". " + reason +
				(cap < 0 ? " Retrying pdf cannot add images." : ' Continue in a separate request with render pages="' + pages + '".'));
		}
		if (wanted.length > cap) {
			if (stats) stats.countDeferred = wanted.length - Math.max(0, cap);
			defer(wanted.slice(Math.max(0, cap)), cap < 0 ? "Non-PDF inputs fill the image limit." : "Image batch limited.");
			if (cap <= 0) return;
			wanted = wanted.slice(0, cap);
		}
		let remaining = opts.remainingImageBytes?.() ?? budget.bytes;
		let tokens = opts.remainingImageTokens?.() ?? budget.tokens;
		opts.onActivity?.(`pdf_render: ${wanted.join(",")} @${dpi}dpi`);
		const options = pageRenderOptions(model, dpi, crop);
		const renderer = opts.headless ?? headlessOverride.current;
		const supplied = await renderer?.renderPdfPages(path, wanted, options).catch(error => {
			lines.push(String(error));
			return [];
		});
		for (const [index, n] of wanted.entries()) {
			signal?.throwIfAborted();
			deferred.delete(n);
			try {
				const png = supplied ? supplied.find(p => p.page === n)?.png : await renderOpenPdfPage(await doc.getPage(n), options, signal);
				if (!png) throw new Error("no page image");
				const image = await preparePageImage(png, model);
				signal?.throwIfAborted();
				const { cost } = image;
				if (cost > tokens || image.data.length > remaining) {
					if (cost > budget.tokens || image.data.length > budget.bytes) throw new Error("Image exceeds request budget. Use lower dpi or crop.");
					if (stats) stats[cost > tokens ? "tokensDeferred" : "bytesDeferred"] = wanted.length - index;
					defer(wanted.slice(index), cost > tokens ? "Image token budget reached." : "Image byte budget reached.");
					break;
				}
				tokens -= cost;
				remaining -= image.data.length;
				images.push({ page: n, data: image.data, mimeType: image.mimeType });
				if (image.hints.length) lines.push(`p${n}: ${image.hints.join(" ")}`);
				read.add(n);
				consulted.add(n);
				visual.add(n);
				missing.delete(n);
				if (crop) cropped.add(n);
				else fullPageDpi.set(n, dpi);
			} catch (error) {
				signal?.throwIfAborted();
				missing.add(n);
				lines.push(`Page ${n}: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		if (images.length) lines.push(`Rendered pages in order${crop ? " (crop only)" : ""}: ${images.map(i => "p" + i.page).join(", ")}`);
	}

	function reportTextGaps(pages: Iterable<number>, lines: string[]) {
		const gaps: number[] = [];
		for (const n of pages) if (cache.text.get(n)?.trim() === "") {
			noText.add(n);
			gaps.push(n);
		}
		if (gaps.length) lines.push("No searchable text on pages " + pdfPageRanges(gaps, "-") + ". Use render by page for visual inspection.");
	}

	function scope(lines: string[], spec?: string) {
		const ignored: string[] = [];
		const selected = parsePageSpec(spec?.trim() || "all", total, ignored);
		const note = ignored.length ? "Ignored in pages: " + ignored.join(", ") + "." : "";
		if (!selected.length) throw new Error(["No matching pages. PDF has " + total + " pages.", note].join(" ").trim());
		if (note) lines.push(note);
		return selected;
	}

	// A focused lookup can return the originals in the same model step.
	// Broad queries return locations only, without choosing an arbitrary match.
	async function locate(args: PdfArgs, snippets: boolean, lines: string[]) {
		const terms = termsOf(args);
		if (!terms.length) throw new Error(snippets ? "search requires a query" : "Specify pages or a query.");
		if (args.exact && args.literal === false) throw new Error("exact requires literal search.");
		opts.onActivity?.("pdf_search: " + terms.join(" / "));
		const pages = scope(lines, args.pages);
		const headings = await source.navigation();
		const { hits, titles } = await pdfSearch(path, terms, {
			// A font-size guess cannot choose a page for a visual lookup. Its
			// text still participates in the ordinary full-text search.
			pages, headings: snippets ? headings : headings.filter(h => h.depth !== undefined), exact: args.exact,
			literal: args.literal ?? true, contextLines: snippets ? args.context_lines ?? 1 : 0,
		}, cache);
		reportTextGaps(pages, lines);
		if (titles.length) lines.push("Matching section starts (navigation only): " + pdfPageRanges(titles.map(h => h.page), "-"));
		const locations = [...titles, ...hits];
		const variants = new Set(locations.flatMap(h => h.tolerant ?? []));
		if (variants.size) lines.push("Spelling-variant matches only (not found as written) for " + [...variants].map(term => JSON.stringify(term)).join(", ") + ". Check the printed lines.");
		if (terms.some(term => !locations.some(h => h.terms.includes(term))) && pages.some(n => cache.text.get(n)?.trim()))
			lines.push("A text search miss does not prove absence. Try another spelling, the info overview or render the page.");
		if (stats) stats.matchPages = new Set(locations.map(h => h.page)).size;
		const selected = new Set<number>();
		const ambiguous = new Set<number>();
		for (const term of terms) {
			const matches = new Set(locations.filter(h => h.terms.includes(term)).map(h => h.page));
			if (terms.length > 1) lines.push(JSON.stringify(term) + ": " + (pdfPageRanges([...matches], "-") || "no matches"));
			if (snippets || !matches.size) continue;
			if (matches.size === 1) {
				selected.add([...matches][0]!);
				continue;
			}
			// A title is a stronger location than an incidental mention. Compare
			// each term separately so ambiguous terms do not hide focused ones.
			const candidates = titles.filter(h => h.terms.includes(term));
			const key = literalKey(term);
			const title = (s: string) => literalKey(s).replace(/^\d+(?:\.\d+)*\.?\s+/, "");
			const named = args.literal === false ? [] : candidates.filter(h => title(h.title) === key);
			const leading = args.literal === false ? [] : candidates.filter(h => title(h.title).startsWith(key));
			const best = named.length ? named : leading.length ? leading : candidates;
			if (best.length === 1 && !args.crop) selected.add(best[0]!.page);
			else for (const n of matches) ambiguous.add(n);
		}
		if (!snippets) {
			if (!locations.length) lines.push("No text or heading matches.");
			if (args.crop && selected.size + ambiguous.size > 1) {
				for (const n of selected) ambiguous.add(n);
				selected.clear();
			}
			if (ambiguous.size) {
				if (stats) stats.ambiguousPages = ambiguous.size;
				lines.push("Multiple locations: " + pdfPageRanges([...ambiguous], "-") + ". Specify pages or narrow the query.");
				const cues = titles.filter(h => ambiguous.has(h.page)).map(t => "p" + t.page + " " + t.title);
				if (!cues.length) cues.push(...source.guide(new Map(sorted(ambiguous).map(n => [n, cache.text.get(n)!])), headings, terms.join(" ")));
				if (cues.length) lines.push("Navigation hints only:", ...distributed(cues, 12).map(cue => cue.slice(0, 120)));
			}
			if (!selected.size) return;
			const other = locations.filter(h => !selected.has(h.page) && !ambiguous.has(h.page));
			if (other.length) lines.push("Other matches: " + pdfPageRanges(other.map(h => h.page), "-") + ".");
			return sorted(selected).join(",");
		}

		const offset = args.offset ?? 0;
		const result = windowed(hits, offset, TEXT_LIMIT, h => {
			const range = h.line === h.endLine ? h.line : h.line + "-" + h.endLine;
			return "=== Page " + h.page + ", line " + range + " ===\n" + h.context;
		}, 40);
		if (!hits.length && pages.some(n => cache.text.get(n)?.trim())) lines.push("No text hits.");
		if (offset || result.next) lines.push(hits.length + " hits on pages " + pdfPageRanges(hits.map(h => h.page), "-") + ".");
		lines.push(...result.lines);
		for (const h of hits.slice(offset, offset + result.lines.length)) {
			consulted.add(h.page);
			if (question && !needsPage) needsPage = await needsImage(h.page);
		}
		if (result.next && stats) stats.continuation = true;
		if (result.next) lines.push("Continue search with offset=" + result.next + ".");
	}

	async function execute(action: string, args: PdfArgs) {
		signal?.throwIfAborted();
		const lines = [`${source.label || basename(path)} · edition ${source.stamp} · Pages: ${total}`];
		const images: RenderedPage[] = [];
		const query = termsOf(args).join(" ") || question;
		switch (action) {
			case "info": {
				opts.onActivity?.("pdf_info: triaging");
				const requested = scope(lines, args.pages);
				const sample = !args.pages && !source.indexed && total > 100;
				const selected = sample ? [...distributed(requested, 10)] : requested;
				const values = await pageTextsFor(path, selected, cache);
				const text = new Map(selected.map(n => [n, values.get(n)!]));
				const guide = source.guide(text, await source.navigation(text), query, sample);
				reportTextGaps(selected, lines);
				lines.push("Navigation hints only. Section end pages are estimates.");
				if (sample) lines.push("Bookmarks plus text sampled on pages " + selected.join(", ") + ". Use info with pages for full ranges.");
				const offset = args.offset ?? 0;
				const result = windowed(guide, offset, 8000, line => line);
				if (!guide.length) lines.push("No text headings. Use render for original pages.");
				if (!offset && result.next) lines.push("Overview:", ...distributed(guide, 12).map(line => line.slice(0, 100)), "Details:");
				lines.push(...result.lines);
				if (result.next && stats) stats.continuation = true;
				if (result.next) lines.push("Continue info with offset=" + result.next + ".");
				break;
			}
			case "search":
				await locate(args, true, lines);
				break;
			case "render":
			case "extract": {
				const spec = args.pages?.trim() || await locate(args, false, lines);
				if (!spec) break;
				const selected = scope(lines, spec);
				if (stats) stats.selected = selected.length;
				if (action === "render") {
					if (args.crop && selected.length !== 1) throw new Error("crop requires one page");
					await render(selected, { dpi: args.dpi ?? (args.crop ? 300 : 200), crop: args.crop }, lines, images);
					break;
				}
				if (args.crop) throw new Error("Use render for a crop.");
				opts.onActivity?.(`pdf_extract: ${spec}`);
				const view = { ...source.forExtraction(args.keys), doc, signal };
				const wanted: number[] = [];
				const automatic = args.images === undefined && (!model || model.input.includes("image"));
				// Select the representation before spending the text budget. Table
				// lookups retain their keyed, structured values alongside the page.
				const output = await pdfExtractWithPages(path, spec, TEXT_LIMIT, view, automatic ? async n => {
					if (!await needsImage(n)) return "text";
					if (wanted.length >= budget.workPages) return "stop";
					wanted.push(n);
					return args.keys?.length ? "text" : "image";
				} : undefined);
				function includeText(result: typeof output, requested: number[]) {
					const rest = requested.slice(result.pagesShown.length);
					if (stats && (rest.length || result.partial)) stats.extractStopped = true;
					if (result.partial) lines.push("Partial text on page " + result.partial + ". Use render or a focused search for the full passage.");
					if (rest.length) lines.push('Continue extract with pages="' + pdfPageRanges(rest, "-") + '".');
					if (result.text) lines.push(result.text);
					for (const n of result.pagesRead) {
						consulted.add(n);
						read.add(n);
						if (result.partial === n || view.text.get(n) !== cache.text.get(n)) {
							if (!text.has(n)) partial.add(n);
						} else partial.delete(n);
						text.add(n);
					}
				}
				if (args.pages?.trim()) reportTextGaps(output.pagesShown, lines);
				includeText(output, selected);
				if (args.typst !== false) {
					const sections = await source.sections(output.pagesShown);
					const terms = termsOf(args);
					const excerpts = notation(sections, terms.length ? terms : [question], args.typst === undefined);
					if (stats && sections.length) {
						stats.notationOffered = sections.length;
						stats.notationIncluded = excerpts.length;
					}
					if (sections.length && !excerpts.length) lines.push("Multiple Typst sections available. Use a focused query or typst=true.");
					if (args.typst && excerpts.length < sections.length) lines.push("Partial Typst selection. Narrow the pages or focus the query for other sections.");
					for (const { page, value } of excerpts) {
						lines.push(value);
						typst.add(page);
						consulted.add(page);
					}
				}
				await render(args.images ? selected : wanted, args, lines, images);
				// A genuine image failure can still leave usable page text. Preserve
				// missingVisual and do not duplicate keyed values or deferred batches.
				const fallback = wanted.filter(n => missing.has(n) && !deferred.has(n) && !text.has(n) && cache.text.get(n)?.trim());
				if (fallback.length) {
					if (stats) stats.fallbackPages = fallback.length;
					lines.push("Incomplete text fallback for pages " + pdfPageRanges(fallback, "-") +
						". Images unavailable. Marks, handwriting and layout remain unverified.");
					const remaining = TEXT_LIMIT - output.text.length;
					if (remaining > 0) includeText(await pdfExtractWithPages(path, fallback.join(","), remaining, view), fallback);
					else lines.push('Use extract with images=false and pages="' + pdfPageRanges(fallback, "-") + '".');
				}
				break;
			}
			default: throw new Error("Unknown PDF action " + action);
		}
		return { text: lines.join("\n"), images };
	}

	return {
		source, total, evidence, read, consulted, execute, get needsPage() { return needsPage; },
		forgetRenderedPages() { fullPageDpi.clear(); },
		async close(remember = true) {
			try {
				if (remember && !signal?.aborted) await source.remember();
			} finally { await task.destroy(); }
		},
	};
}

export function createLocalPdfTool(model?: PdfModel, isolated = false, takeImageSlots?: PdfOptions["takeImageSlots"]): AgentTool<typeof localPdfInput> {
	return {
		name: "pdf", label: "pdf",
		description: "Read a local PDF. info: page guide. search: text hits. Both accept page ranges and continuation offsets. extract: prose as text, visual pages as originals, relevant verified Typst when available. render: originals or one crop for handwriting, marks and layout. Group pages (e.g. 2-4,9) or focused queries in one call per document. Continue with the returned ranges.",
		parameters: localPdfInput,
		execute: serverExecute("pdf", localPdfInput, async ({ path, action, ...args }, { signal }) => {
			const selection: NonNullable<PdfAccess["selection"]> = {};
			const pdf = await openLocalPdf(resolveSourcePath(path.trim()), model, { isolated, abortSignal: signal, takeImageSlots, selection }, action === "info" ? args.query : "");
			try {
				const result = await pdf.execute(action, args);
				if (result.images.length) selection.rendered = result.images.length;
				return { ...result, details: { action, ...pdf.evidence(), selection } satisfies PdfAccess };
			} finally { await pdf.close(); }
		}),
	};
}
