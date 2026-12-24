import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Tool } from "@earendil-works/pi-ai";
import { Type, type Static } from "typebox";
import type { PdfAccess } from "../../core/contracts/jobs.ts";
import { processImage } from "../image-processing/index.ts";
import { serverExecute } from "../tool-execute.ts";
import { digest } from "../subjects.ts";
import { headlessOverride, renderOpenPdfPage, type HeadlessApi } from "../subagents/headless.ts";
import { pageGuide } from "../subagents/pdf-index.ts";
import { openPdfBytes, pageTextsFor, parsePageSpec, pdfExtractWithPages, pdfPageInfo, pdfSearch } from "../subagents/pdf-ops.ts";
import { pdfSource } from "../subagents/pdf-source.ts";
import { resolveSourcePath } from "./fs-shared.ts";
import type { ReadModel } from "./read.ts";

const pages = Type.String({ minLength: 1, description: "1-based PDF pages, e.g. 3, 1-4, 2,7 or all." });
const keys = Type.Optional(Type.Array(Type.String(), { maxItems: 12, description: "Table first-column values in the printed units." }));
const dpi = Type.Optional(Type.Integer({ minimum: 72, maximum: 300 }));
const crop = Type.Optional(Type.Object({
	x: Type.Number({ minimum: 0, maximum: 1 }), y: Type.Number({ minimum: 0, maximum: 1 }),
	width: Type.Number({ exclusiveMinimum: 0, maximum: 1 }), height: Type.Number({ exclusiveMinimum: 0, maximum: 1 }),
}, { description: "Zoom on one page. Fractions from top left, x + width and y + height must fit in 1." }));
const query = Type.String({ minLength: 1, description: "Search term or section of interest." });
const literal = Type.Optional(Type.Boolean({ description: "Literal search (default), false for regex." }));
const context_lines = Type.Optional(Type.Integer({ minimum: 0, maximum: 8 }));
const localPdfInput = Type.Object({
	path: Type.String({ minLength: 1, description: "Assigned @source key or local PDF path." }),
	action: Type.Union([Type.Literal("info"), Type.Literal("search"), Type.Literal("extract"), Type.Literal("render")]),
	pages: Type.Optional(pages), query: Type.Optional(query), literal, context_lines, keys, crop, dpi,
});
type PdfArgs = Omit<Static<typeof localPdfInput>, "action" | "path">;
const TEXT_LIMIT = 24_000;
const IMAGE_LIMIT = 6;

/** The fallback reader already has a fixed source. Both providers use the same operations. */
export function createPdfTools(_pdfPath: string): Record<string, Tool> {
	return {
		pdf_info: { name: "pdf_info", description: "Page count and navigation hints.", parameters: Type.Object({}) },
		pdf_extract: { name: "pdf_extract", description: "Page text and images of flagged pages.", parameters: Type.Object({ pages, keys }) },
		pdf_render: { name: "pdf_render", description: "Original images, up to 6 pages per call.", parameters: Type.Object({ pages, dpi, crop }) },
		pdf_search: { name: "pdf_search", description: "Search with context lines.", parameters: Type.Object({ query, context_lines, literal }) },
	};
}

export type RenderedPage = { page: number; data: string; mimeType: string };

type PdfOptions = {
	isolated?: boolean;
	abortSignal?: AbortSignal;
	headless?: HeadlessApi;
	onActivity?: (line: string) => void;
};

const sorted = (values: Set<number>) => [...values].sort((a, b) => a - b);

/** One snapshot for text, images and edition. Only the text cache outlives the read. */
export async function openLocalPdf(path: string, model: ReadModel | undefined, opts: PdfOptions = {}, question = "") {
	const signal = opts.abortSignal;
	signal?.throwIfAborted();
	const file = await stat(path);
	if (!file.isFile()) throw new Error("not a regular file");
	if (!file.size) throw new Error("file is empty");
	const bytes = await readFile(path, { signal });
	const key = digest(bytes);
	const { doc, task } = await openPdfBytes(new Uint8Array(bytes), signal);
	const total = doc.numPages;
	const source = await pdfSource(path, total, !!opts.isolated, question, key).catch(async error => {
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
	const fullPageDpi = new Map<number, number>();
	const read = new Set<number>();
	const consulted = new Set<number>();
	let needsPage = false;

	function evidence(): Omit<PdfAccess, "action"> {
		return {
			path, edition: source.stamp, ...(source.label ? { sourceLabel: source.label } : {}),
			pagesRead: sorted(read), pagesConsulted: sorted(consulted),
			coverage: {
				total, text: sorted(text), visual: sorted(visual), partial: sorted(partial), typst: sorted(typst),
				missingVisual: sorted(missing), ...(deferred.size ? { deferred: sorted(deferred) } : {}),
				...(cropped.size ? { cropped: sorted(cropped) } : {}),
			},
		};
	}

	async function needsImage(n: number) {
		if (source.kind || typst.has(n)) return true;
		const p = source.edition.info?.pages[n - 1] ?? await pdfPageInfo(await doc.getPage(n));
		return !p.text_length || p.image_count > 0 || p.vector_graphics || p.layout_sensitive || p.math_density >= 0.03;
	}

	async function render(wanted: number[], { dpi = 200, crop }: PdfArgs, lines: string[], images: RenderedPage[]) {
		if (!crop) {
			const fresh = wanted.filter(n => (fullPageDpi.get(n) ?? 0) < dpi);
			if (fresh.length < wanted.length) lines.push("Full-page images already provided at this or higher resolution are not repeated.");
			wanted = fresh;
		}
		if (!wanted.length) return;
		const limits = model?.inputLimits?.images;
		const cap = Math.min(IMAGE_LIMIT, limits?.maxPerMessage ?? Infinity, limits?.maxPerRequest ?? Infinity);
		if ((model && !model.input.includes("image")) || cap <= 0) {
			for (const n of wanted) missing.add(n);
			lines.push("Current model cannot receive images for pages " + wanted.join(", ") + ".");
			return;
		}
		if (wanted.length > cap) {
			const pending = wanted.slice(cap);
			for (const n of pending) deferred.add(n);
			lines.push("Image batch limited. Use render next for pages " + pending.join(", ") + ".");
			wanted = wanted.slice(0, cap);
		}
		opts.onActivity?.(`pdf_render: ${wanted.join(",")} @${dpi}dpi`);
		const resize = limits?.resize;
		const rawFit = Math.max(resize?.maxWidth ?? 2000, resize?.maxHeight ?? 2000);
		const fitLongSide = Number.isFinite(rawFit) && rawFit > 0 ? Math.min(2048, rawFit) : 2000;
		const options = { dpi, fitLongSide, ...(crop ? { crop } : {}) };
		const renderer = opts.headless ?? headlessOverride.current;
		const supplied = await renderer?.renderPdfPages(path, wanted, options).catch(error => {
			lines.push(String(error));
			return [];
		});
		for (const n of wanted) {
			signal?.throwIfAborted();
			deferred.delete(n);
			try {
				const png = supplied ? supplied.find(p => p.page === n)?.png : await renderOpenPdfPage(await doc.getPage(n), options, signal);
				if (!png) throw new Error("no page image");
				const image = await processImage(png, "image/png", { resizeOptions: resize });
				signal?.throwIfAborted();
				if (!image.ok) throw new Error(image.message);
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
		if (images.length) lines.push(`Images in order${crop ? " (crop only)" : ""}: ${images.map(i => "p" + i.page).join(", ")}`);
	}

	async function execute(action: string, args: PdfArgs) {
		signal?.throwIfAborted();
		const lines = [`${source.label || basename(path)} · edition ${source.stamp} · Pages: ${total}`];
		const images: RenderedPage[] = [];
		const query = args.query?.trim() || question;
		switch (action) {
			case "info": {
				opts.onActivity?.("pdf_info: triaging");
				let directory = source.directory;
				if (!directory) {
					const sample = total <= 100 ? parsePageSpec("all", total) : Array.from({ length: 10 }, (_, i) => 1 + Math.round((total - 1) * i / 9));
					const values = await pageTextsFor(path, sample, cache);
					directory = pageGuide(new Map(sample.map(n => [n, values.get(n)!])), [], query);
				}
				lines.push("Navigation hints only (partial):", directory?.slice(0, 8000) || "No text headings. Use render for original pages.");
				break;
			}
			case "search": {
				if (!args.query?.trim()) throw new Error("search requires a query");
				opts.onActivity?.(`pdf_search: "${query}"`);
				const { hits } = await pdfSearch(path, query, { literal: args.literal ?? true, contextLines: args.context_lines ?? 1 }, cache);
				let remaining = TEXT_LIMIT;
				let shown = 0;
				for (const h of hits.slice(0, 40)) {
					if (remaining <= 0) break;
					const value = `=== Page ${h.page}, line ${h.line} ===\n${h.context}`;
					lines.push(value.slice(0, remaining));
					remaining -= value.length;
					consulted.add(h.page);
					if (question && !needsPage) needsPage = await needsImage(h.page);
					shown++;
				}
				if (!shown) lines.push("No text hits.");
				if (remaining < 0 || hits.length > shown) lines.push("Search results truncated. Narrow the query.");
				break;
			}
			case "render":
			case "extract": {
				if (!args.pages?.trim()) throw new Error(action + " requires pages");
				const selected = parsePageSpec(args.pages, total);
				if (!selected.length) throw new Error("No matching pages. PDF has " + total + " pages.");
				if (action === "render") {
					if (args.crop && selected.length !== 1) throw new Error("crop requires one page");
					await render(selected, { dpi: args.dpi ?? (args.crop ? 300 : 200), crop: args.crop }, lines, images);
					break;
				}
				if (args.crop) throw new Error("Use render for a crop.");
				opts.onActivity?.(`pdf_extract: ${args.pages}`);
				const view = { ...source.forExtraction(args.keys), doc, signal };
				const output = await pdfExtractWithPages(path, args.pages, TEXT_LIMIT, view);
				lines.push(output.text);
				let budget = 8000;
				for (const n of output.pagesRead) {
					consulted.add(n);
					read.add(n);
					if (output.partial === n || view.text.get(n) !== cache.text.get(n)) {
						if (!text.has(n)) partial.add(n);
					} else partial.delete(n);
					text.add(n);
					for (const section of await source.sections(cache.text.get(n)!, query, n)) {
						if (section.length > budget) continue;
						lines.push(`Verified Typst notation for a section starting on p. ${n} (check extent on PDF):\n${section}`);
						budget -= section.length;
						typst.add(n);
					}
				}
				const wanted: number[] = [];
				for (const n of output.pagesShown) if (!fullPageDpi.has(n) && await needsImage(n)) wanted.push(n);
				await render(wanted, args, lines, images);
				break;
			}
			default: throw new Error("Unknown PDF action " + action);
		}
		return { text: lines.join("\n"), images };
	}

	return {
		source, total, evidence, read, consulted, execute, get needsPage() { return needsPage; },
		async close(remember = true) {
			try {
				if (remember && !signal?.aborted) await source.remember();
			} finally { await task.destroy(); }
		},
	};
}

export function createLocalPdfTool(model?: ReadModel, isolated = false): AgentTool<typeof localPdfInput> {
	return {
		name: "pdf", label: "pdf",
		description: "Read a local PDF directly. info: page guide. search: text hits for query. extract: pages as text with images for math, graphics and scans. render: original pages or one crop for marks, handwriting and layout. Up to 6 images per call.",
		parameters: localPdfInput,
		execute: serverExecute("pdf", localPdfInput, async ({ path, action, ...args }, { signal }) => {
			const pdf = await openLocalPdf(resolveSourcePath(path.trim()), model, { isolated, abortSignal: signal }, action === "info" ? args.query : "");
			try {
				const result = await pdf.execute(action, args);
				return { ...result, details: { action, ...pdf.evidence() } satisfies PdfAccess };
			} finally { await pdf.close(); }
		}),
	};
}
