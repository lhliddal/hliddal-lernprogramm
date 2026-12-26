import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { basename, dirname, join } from "node:path";
import { PATHS } from "../../../config.ts";
import { digest } from "../subjects.ts";
import { resolveSourcePath } from "../tools/fs-shared.ts";
import { pageMarkdown } from "./pdf-markdown.ts";

interface Section { number: string; tag: string; title: string; file: string; page: number; x: string; y: string; keywords: string[] }
interface ZsfIndex { version: number; pdf: string; hashes: Record<string, string>; sections: Section[] }
export interface PdfTable {
	page: number;
	name: string;
	columns: string[];
	rows: string[][];
}
export interface Heading { page: number; title: string; depth?: number }
interface Bookmark extends Heading { depth: number }
interface Copy {
	version: number;
	pdf: string;
	pages: Record<string, string>;
	tables: PdfTable[];
	outline?: Bookmark[];
	headings?: Heading[];
}

// Reopen on a hit so access changes and replacements take effect immediately.
const prepared = new Map<string, { revision: string; data: unknown }>();
async function companionJson<T>(path: string): Promise<T> {
	const file = await open(path, "r");
	try {
		const stat = await file.stat({ bigint: true });
		const revision = [stat.dev, stat.ino, stat.ctimeNs, stat.size].join("/");
		const cached = prepared.get(path);
		if (cached?.revision === revision) return cached.data as T;
		const data: T = JSON.parse(await file.readFile("utf8"));
		prepared.delete(path);
		if (stat.size <= 8_000_000n) {
			prepared.set(path, { revision, data });
			if (prepared.size > 8) prepared.delete(prepared.keys().next().value!);
		}
		return data;
	} finally { await file.close(); }
}

// Only explicitly registered builds. The PDF remains usable if its index is missing/stale.
export async function buildIndex(file: string, key: string, count: number): Promise<ZsfIndex | undefined> {
	try {
		const path = resolveSourcePath(join(/* turbopackIgnore: true */ dirname(file), "build", basename(file) + ".index.json"));
		const data = await companionJson<ZsfIndex>(path);
		if (data.version === 1 && data.pdf === key && data.hashes && data.sections.every(s =>
			typeof s.number === "string" && typeof s.title === "string" && typeof s.tag === "string" &&
			Array.isArray(s.keywords) && s.keywords.every(word => typeof word === "string") &&
			Number.isInteger(s.page) && s.page >= 1 && s.page <= count && /^chapters\/\d+_[\w-]+\.typ$/.test(s.file))) return data;
	} catch { /* PDF only */ }
}

export type TypstSection = Pick<Section, "page" | "number" | "title" | "keywords"> & { text: string };

/** Read each verified chapter once per lookup, even for multiple pages. */
export async function indexedSections(file: string, index: ZsfIndex, pages: number[]) {
	const wanted = new Set(pages);
	const results: TypstSection[] = [];
	const chapters = new Map<string, string[]>();
	for (const { file: name, tag, number, title, page, keywords } of index.sections) {
		if (!wanted.has(page)) continue;
		try {
			if (!chapters.has(name)) {
				chapters.set(name, []);
				const bytes = await readFile(resolveSourcePath(join(/* turbopackIgnore: true */ dirname(file), name)));
				if (digest(bytes) !== index.hashes[name]) continue;
				const source = bytes.toString("utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
				chapters.set(name, source.split(/(?=^={1,2} )/m));
			}
			const block = chapters.get(name)!.find(b => b.split("\n", 1)[0]?.trimEnd().endsWith(tag));
			if (block) results.push({ page, number, title, keywords, text: block.trim() });
		} catch { /* File removed or no longer permitted. */ }
	}
	return results;
}

/** Use the first column as printed (including its unit). A pressure can select a whole block. */
export function tableExcerpt(table: PdfTable, keys: string[]) {
	const normalize = (value: string) => {
		const token = value.trim().replace("−", "-").replace(",", ".");
		return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token) ? String(Number(token)) : token.toLowerCase();
	};
	const wanted = new Set(keys.map(normalize));
	const rows = table.rows.filter(row => wanted.has(normalize(row[0]!)));
	for (const row of rows) wanted.delete(normalize(row[0]!));
	return [
		`Selected rows only — ${table.name}`,
		table.columns.join(" | "),
		...rows.map(row => row.join(" | ")),
		...(wanted.size ? [`No exact first-column match on this page for ${[...wanted].join(", ")}. Check the image or extract without keys.`] : []),
	].join("\n");
}

/** Font-derived headings already carry Markdown markers. Numbered headings
 * can also be recognisable in handouts using a uniform type size. */
export function pageHeadings(text: Map<number, string>) {
	const headings: Heading[] = [];
	for (const [page, content] of text) {
		for (const line of content.split("\n")) {
			if (!/^#{1,3} |^(?:Kapitel |Chapter )?\d+(?:\.\d+)*\.?\s+\p{L}/u.test(line)) continue;
			const title = line.replace(/^#+ /, "").trim();
			if (title.length && title.length <= 150) headings.push({ page, title });
		}
	}
	return headings;
}

/** Preserve every bookmark and section. End pages are inferred from the next
 * sibling or ancestor and are only navigation hints. Large mathematical type
 * and prose fragments often look like headings in the extracted Markdown. */
export function pageGuide(text: Map<number, string>, tables: PdfTable[], question: string, headings: Heading[], count: number, sample: boolean) {
	const terms = question.toLowerCase().match(/\p{L}{5,}/gu) ?? [];
	const seen = new Set<string>();
	const lines: string[] = [];
	const inferred: string[] = [];
	const mapped = new Set(headings.filter(h => h.depth !== undefined).map(h => h.page));
	// A guessed heading must never shorten a real bookmark's range.
	for (const structured of [true, false]) {
		const stack: { page: number; depth: number }[] = [];
		const entries: string[] = [];
		for (let i = headings.length - 1; i >= 0; i--) {
			const { page, title, depth } = headings[i]!;
			if ((depth !== undefined) !== structured) continue;
			if (!structured && (mapped.has(page) || title.length > 100 || !/\p{L}{3}/u.test(title)
				|| !/^[\p{L}\p{N}]/u.test(title) || /[=⇔→−+]|[.,;?!:-]$/u.test(title))) continue;
			const number = title.match(/^(?:Chapter |Kapitel )?(\d+(?:\.\d+)*\.?)\s+\p{L}{3}/u)?.[1];
			const level = depth ?? (number?.includes(".") && text.size === count ? number.replace(/\.$/, "").split(".").length - 1 : undefined);
			let last = page;
			if (level !== undefined) {
				// A child can start on the same page as the next chapter.
				while (stack.length && stack.at(-1)!.depth > level) last = Math.max(last, stack.pop()!.page);
				last = Math.max(last, (stack.at(-1)?.page ?? count + 1) - 1);
				stack.push({ depth: level, page });
			}
			if (!text.has(page) && !sample) continue;
			seen.add(title);
			const indent = "  ".repeat(Math.min(8, level ?? 0));
			entries.push(indent + "p" + page + (last > page ? "-" + last : "") + " " + title);
		}
		(structured ? lines : inferred).push(...entries.reverse());
	}
	for (const [page, content] of [...text].sort(([a], [b]) => a - b)) {
		const table = tables.find(t => t.page === page);
		if (table) {
			const keys = [...new Set(table.rows.map(row => row[0]!))];
			const range = keys.length <= 10 ? keys.join(", ") : `${keys[0]}…${keys.at(-1)}`;
			lines.push(`p${page} ${table.name}; key ${table.columns[0]}: ${range}`);
			continue;
		}
		const hints: { cue: string; score: number }[] = [];
		const labels = new Set<string>();
		for (const line of content.split("\n")) {
			const plain = line.replace(/^#{1,3} |^- /, "").trim();
			const cue = plain.split(/[=:]/, 1)[0]!.trim();
			// Numbered headings and exercise identifiers are useful even when
			// the question itself is long or spans several pages.
			const label = (!mapped.has(page) && plain.match(/^\d+(?:\.\d+)+(?=\.?\s+\p{L}{2})/u))
				|| plain.match(/^(?:[A-Z]{1,3}\s*\d+[a-z]?(?=\s*[:(]|$)|(?:Aufgabe|Teil|Exercise|Problem|Question|Kapitel|Section)\s*\d+(?:\.\d+)*[a-z]?\b)/);
			if (label) {
				labels.add(label[0]);
				if (!/\p{L}{4}/u.test(cue.slice(label[0].length).replace(/\(.*?\)/g, ""))) continue;
			}
			const match = terms.some(term => cue.toLowerCase().includes(term));
			if ((!match && mapped.has(page)) || cue.length > 65 || !/\p{L}{5}/u.test(cue) || seen.has(cue)) continue;
			const score = (match ? 4 : 0) + (line.startsWith("#") ? 2 : 0) + (/^\d+(?:\.\d+)*[.)]?\s/.test(cue) ? 1 : 0);
			hints.push({ cue, score });
		}
		const ordered = hints.sort((a, b) => b.score - a.score).map(h => h.cue);
		const selected = [...new Set([...labels, ...ordered.slice(0, labels.size ? 1 : text.size <= 5 ? 5 : 2)])];
		for (const cue of selected) seen.add(cue);
		for (let i = 0; i < selected.length; i += 32) lines.push(`p${page} ${selected.slice(i, i + 32).join(" / ")}`);
	}
	return [...lines, ...inferred];
}

const copyFile = (key: string) => join(/* turbopackIgnore: true */ PATHS.data, "subject-copies", key + ".json");

export async function cachedCopy(key: string, count?: number) {
	try {
		const data = await companionJson<Copy>(copyFile(key));
		if (![1, 2, 3].includes(data.version) || data.pdf !== key) return;
		count ??= Object.keys(data.pages).length;
		const text = new Map<number, string>();
		for (let n = 1; n <= count; n++) {
			const page = data.pages[n];
			if (typeof page !== "string") return;
			text.set(n, page);
		}
		if (Object.keys(data.pages).length !== count || !Array.isArray(data.tables) ||
			!data.tables.every(t => text.has(t.page) && typeof t.name === "string" && Array.isArray(t.columns) &&
				Array.isArray(t.rows) && t.rows.every(row => Array.isArray(row) && typeof row[0] === "string"))) return;
		const isHeading = (b: Heading) => text.has(b.page) && typeof b.title === "string";
		if (data.version === 3 && (!Array.isArray(data.headings) || !data.headings.every(isHeading) ||
			!Array.isArray(data.outline) || !data.outline.every(b => isHeading(b) && Number.isInteger(b.depth) && b.depth >= 0))) return;
		// Old copies stored the original text separately from the verified rows.
		if (data.version === 1) {
			for (const table of data.tables) {
				const lines = text.get(table.page)!.split("\n");
				const rows = table.rows.map(row => row.join(" | "));
				const numeric = new Set(table.rows.map(row => [...row, row[0]].join(" ")));
				const first = lines.findIndex(line => numeric.has(line.trim()));
				if (first < 0) continue;
				const other = lines.filter(line => !numeric.has(line.trim()));
				other.splice(first, 0, table.name, table.columns.join(" | "), ...rows);
				text.set(table.page, other.join("\n"));
			}
		}
		return { text, tables: data.tables, headings: data.version === 3 ? data.headings! : pageHeadings(text), outline: data.version === 3 ? data.outline : undefined };
	} catch { /* Missing or unusable copy: read the PDF directly. */ }
}

/** PDF.js bookmarks can point at named destinations, page references or zero-based indices.
 * Keep child destinations even when their parent is only a group or external link. */
export async function bookmarks(doc: PDFDocumentProxy, signal?: AbortSignal) {
	const entries: Bookmark[] = [];
	const roots = await doc.getOutline().catch(() => null);
	async function visit(items: NonNullable<typeof roots>, depth: number) {
		for (const item of items) {
			signal?.throwIfAborted();
			try {
				const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
				if (dest?.length) {
					const page = 1 + (typeof dest[0] === "number" ? dest[0] : await doc.getPageIndex(dest[0]));
					const title = item.title.trim().replace(/\s+/g, " ");
					if (title && Number.isInteger(page) && page >= 1 && page <= doc.numPages) entries.push({ page, title, depth });
				}
			} catch { /* An unresolved target is not a page reference. */ }
			if (item.items?.length) await visit(item.items, depth + 1);
		}
	}
	await visit(roots ?? [], 0);
	return entries;
}

/** Build only searchable data. Page images are rendered on demand from the original. */
export async function indexPdf(doc: PDFDocumentProxy, signal?: AbortSignal) {
	const text = new Map<number, string>();
	for (let n = 1; n <= doc.numPages; n++) {
		signal?.throwIfAborted();
		text.set(n, await pageMarkdown(await doc.getPage(n), signal));
	}
	return { text, tables: [] as PdfTable[], headings: pageHeadings(text), outline: await bookmarks(doc, signal) };
}

type Index = Awaited<ReturnType<typeof indexPdf>>;

export async function writeCopy(key: string, { text, tables, outline, headings }: Index) {
	const dest = copyFile(key);
	await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
	const pending = dest + "." + randomUUID() + ".tmp";
	const data: Copy = { version: 3, pdf: key, pages: Object.fromEntries(text), tables, outline, headings };
	try {
		await writeFile(pending, JSON.stringify(data), { mode: 0o600 });
		await rename(pending, dest);
	} finally { await rm(pending, { force: true }); }
}

// Several tools can open the same edition concurrently. Share only the local extraction,
// never a question, a rendered image, a provider request or an unverified path.
const indexing = new Map<string, Promise<Index>>();

export async function readCopy(key: string, count: number, doc?: PDFDocumentProxy, signal?: AbortSignal) {
	const copy = await cachedCopy(key, count);
	if (copy?.outline) return { ...copy, outline: copy.outline };
	if (!doc) return copy && { ...copy, outline: [] };
	let pending = indexing.get(key);
	if (!pending) {
		pending = (async () => {
			// Earlier versions include reviewed table rows. Retain them and extract only the missing outline.
			const result = copy ? { ...copy, outline: await bookmarks(doc, signal) } : await indexPdf(doc, signal);
			signal?.throwIfAborted();
			await writeCopy(key, result).catch(() => { /* Read-only profile: use the index in memory. */ });
			return result;
		})().finally(() => indexing.delete(key));
		indexing.set(key, pending);
	}
	try {
		return await pending;
	} catch {
		signal?.throwIfAborted();
		// If indexing failed, selected pages and original images are still accessible.
		return copy && { ...copy, outline: [] };
	}
}
