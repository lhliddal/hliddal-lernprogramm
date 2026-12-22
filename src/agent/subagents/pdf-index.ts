import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { PATHS } from "../../../config.ts";
import { digest } from "../subjects.ts";
import { resolveSourcePath } from "../tools/fs-shared.ts";
import type { PdfInfo } from "./pdf-ops.ts";

interface Section { number: string; tag: string; title: string; file: string; page: number; x: string; y: string; keywords: string[] }
interface ZsfIndex { version: number; pdf: string; hashes: Record<string, string>; sections: Section[] }
interface Table { page: number; name: string; columns: string[]; rows: string[][] }
interface Copy { version: number; pdf: string; info: PdfInfo; pages: Record<string,string>; tables: Table[] }

// Only explicitly registered builds. The PDF remains usable if its index is missing/stale.
export async function buildIndex(file: string, key: string): Promise<ZsfIndex | undefined> {
	try {
		const path = resolveSourcePath(join(/* turbopackIgnore: true */ dirname(file), "build", basename(file) + ".index.json"));
		const data: ZsfIndex = JSON.parse(await readFile(path, "utf8"));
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

export async function readCopy(key: string, count: number) {
	try {
		const data: Copy = JSON.parse(await readFile(join(PATHS.data, "subject-copies", key + ".json"), "utf8"));
		if (data.version !== 1 || data.pdf !== key || data.info.page_count !== count || data.info.pages.length !== count) return;
		const text = new Map(Object.entries(data.pages).map(([n, page]) => [Number(n), page]));
		if (!data.info.pages.every(p => typeof text.get(p.page) === "string")) return;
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
		return { text, info: data.info, tables: data.tables.map(t => `p${t.page} ${t.name}: ${t.columns[0]} ${t.rows[0]?.[0]}…${t.rows.at(-1)?.[0]}`) };
	} catch { /* Missing or unusable copy: read the PDF directly. */ }
}
