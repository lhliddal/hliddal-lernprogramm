import { open, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { PATHS } from "../../../config.ts";
import { digest } from "../subjects.ts";
import { resolveSourcePath } from "../tools/fs-shared.ts";
import type { PdfInfo } from "./pdf-ops.ts";

interface Section { number: string; tag: string; title: string; file: string; page: number; x: string; y: string; keywords: string[] }
interface ZsfIndex { version: number; pdf: string; hashes: Record<string, string>; sections: Section[] }
export interface PdfTable {
	page: number;
	name: string;
	columns: string[];
	rows: string[][];
}
interface Copy { version: number; pdf: string; info: PdfInfo; pages: Record<string,string>; tables: PdfTable[] }

// Keep only companions explicitly prepared by an empty start. Open the current
// file even on a hit so access changes and replacements take effect immediately.
const prepared = new Map<string, { revision: string; data: unknown }>();
async function companionJson<T>(path: string, prepare: boolean): Promise<T> {
	const file = await open(path, "r");
	try {
		const stat = await file.stat({ bigint: true });
		const revision = [stat.dev, stat.ino, stat.ctimeNs, stat.size].join("/");
		const cached = prepared.get(path);
		if (cached?.revision === revision) return cached.data as T;
		const data: T = JSON.parse(await file.readFile("utf8"));
		prepared.delete(path);
		if (prepare && stat.size <= 8_000_000n) {
			prepared.set(path, { revision, data });
			if (prepared.size > 8) prepared.delete(prepared.keys().next().value!);
		}
		return data;
	} finally { await file.close(); }
}

// Only explicitly registered builds. The PDF remains usable if its index is missing/stale.
export async function buildIndex(file: string, key: string, prepare = false): Promise<ZsfIndex | undefined> {
	try {
		const path = resolveSourcePath(join(/* turbopackIgnore: true */ dirname(file), "build", basename(file) + ".index.json"));
		const data = await companionJson<ZsfIndex>(path, prepare);
		if (data.version === 1 && data.pdf === key && data.hashes && data.sections.every(s =>
			typeof s.number === "string" && typeof s.title === "string" && typeof s.tag === "string" &&
			Array.isArray(s.keywords) && Number.isInteger(s.page) && /^chapters\/\d+_[\w-]+\.typ$/.test(s.file))) return data;
	} catch { /* PDF only */ }
}

export async function indexedSections(file: string, index: ZsfIndex, page: number, question: string) {
	const results: string[] = [];
	const requested = new Set(question.match(/\b\d+\.\d+\b/g));
	const chapters = new Map<string,string>();
	for (const { file: name, tag, number } of index.sections.filter(s => s.page === page)) {
		try {
			if (!chapters.has(name)) {
				const bytes = await readFile(resolveSourcePath(join(/* turbopackIgnore: true */ dirname(file), name)));
				if (digest(bytes) !== index.hashes[name]) continue;
				chapters.set(name, bytes.toString("utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""));
			}
			const block = chapters.get(name)!.split(/(?=^={1,2} )/m).find(b => b.split("\n", 1)[0]?.trimEnd().endsWith(tag));
			if (!block) continue;
			if (requested.has(number)) results.unshift(block.trim());
			else results.push(block.trim());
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

/** Navigation hints, never evidence. Strip repeated headers and avoid presenting flattened equations as titles. */
export function pageGuide(text: Map<number, string>, tables: PdfTable[], question: string) {
	const terms = question.toLowerCase().match(/\p{L}{5,}/gu) ?? [];
	const seen = new Set<string>();
	const lines: string[] = [];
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
			const label = plain.match(/^(?:[A-Z]{1,3}\s*\d+[a-z]?(?=\s*[:(]|$)|(?:Aufgabe|Teil|Exercise|Problem|Question|Kapitel|Section)\s*\d+(?:\.\d+)*[a-z]?\b)/);
			if (label) labels.add(label[0]);
			if (cue.length > 65 || !/\p{L}{5}/u.test(cue) || seen.has(cue)) continue;
			const match = terms.some(term => cue.toLowerCase().includes(term));
			const score = (match ? 4 : 0) + (line.startsWith("#") ? 2 : 0) + (/^\d+(?:\.\d+)*[.)]?\s/.test(cue) ? 1 : 0);
			hints.push({ cue, score });
		}
		const ordered = hints.sort((a, b) => b.score - a.score).map(h => h.cue);
		const selected = labels.size
			? [...new Set([...labels, ...ordered.slice(0, 1)])].slice(0, 64)
			: [...new Set(ordered)].slice(0, text.size <= 5 ? 10 : 4);
		for (const cue of selected) seen.add(cue);
		if (selected.length) lines.push(`p${page} ${selected.join(" / ")}`);
		else if (!content.trim()) lines.push(`p${page} [no page text]`);
	}
	return lines.join("\n");
}

export async function readCopy(key: string, count: number, question = "", prepare = false) {
	try {
		const data = await companionJson<Copy>(join(/* turbopackIgnore: true */ PATHS.data, "subject-copies", key + ".json"), prepare);
		if (![1, 2].includes(data.version) || data.pdf !== key || data.info.page_count !== count || data.info.pages.length !== count) return;
		const text = new Map(Object.entries(data.pages).map(([n, page]) => [Number(n), page]));
		if (!data.info.pages.every(p => typeof text.get(p.page) === "string")) return;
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
		return { text, info: data.info, tables: data.tables, directory: pageGuide(text, data.tables, question) };
	} catch { /* Missing or unusable copy: read the PDF directly. */ }
}
