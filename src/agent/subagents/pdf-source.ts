import { digest, editionStamp, registeredSource } from "../subjects.ts";
import { buildIndex, indexedSections, readCopy, tableExcerpt } from "./pdf-index.ts";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PATHS } from "../../../config.ts";
import { resolveSourcePath } from "../tools/fs-shared.ts";
import { pdfInfo, type PdfInfo, type PdfTextCache } from "./pdf-ops.ts";

// Only explicitly registered course PDFs may have precomputed, local reading copies.
interface Edition extends PdfTextCache { info?: PdfInfo }
const recent = new Map<string, Edition>();

export async function pdfSource(file: string, count: number, isolated: boolean, question = "") {
	const key = digest(await readFile(file));
	// Do not mutate a shared edition until the final content check succeeds.
	const cached = isolated ? undefined : recent.get(key);
	const registration = isolated ? undefined : await registeredSource(file);
	// A newly linked PDF can use the same verified companion index as a
	// source registered explicitly as Typst in an older profile.
	const index = registration?.kind === "typst" || registration?.kind === "pdf" ? await buildIndex(file, key) : undefined;
	const kind = index ? "typst" : registration?.kind;
	const copy = kind === "pdf" || kind === "tables" ? await readCopy(key, count, question) : undefined;
	// A decimal in a calculation is not a chapter request.
	const requested = new Set([...question.matchAll(/(?:\b(?:Kapitel|Abschnitt|Kap\.|section|chapter)|§)\s*(\d+\.\d+)\b/gi)].map(m => m[1]));
	const matched = index?.sections.filter(s => requested.has(s.number));
	const sections = matched?.length ? matched : index?.sections;
	const edition: Edition = { count, text: new Map(copy?.text ?? cached?.text), info: copy?.info ?? cached?.info };
	let manifest: Promise<Record<string, string> | null> | undefined;
	return {
		edition, stamp: editionStamp(key), kind, label: registration?.label,
		directory: sections?.map(s => `p${s.page} ${s.number} ${s.title}`).join("\n") ?? copy?.directory,
		// Filter only the model-facing view. Full pages stay available for search and follow-up reads.
		forExtraction(keys?: string[]) {
			if (!keys?.length || !copy?.tables.length) return edition;
			const text = new Map(edition.text);
			for (const table of copy.tables) text.set(table.page, tableExcerpt(table, keys));
			return { count, text };
		},
		async info() {
			edition.info ??= await pdfInfo(file);
			return { ...edition.info, path: file };
		},
		async remember() {
			if (digest(await readFile(file)) !== key) throw new Error("PDF changed during reading. Please retry.");
			if (copy || isolated || count > 500 || [...edition.text.values()].reduce((n, text) => n + text.length, 0) > 2_000_000) return;
			recent.delete(key);
			recent.set(key, edition);
			if (recent.size > 8) recent.delete(recent.keys().next().value!);
		},
		async sections(page: string, question: string, number?: number) {
			if (isolated) return [];
			if (index && number) return indexedSections(file, index, number, question);
			const headings = [...page.matchAll(/^(?:#+\s*)?(\d+)\.(\d+)\.?[ \t]+(.+)$/gm)];
			if (!headings.length) return [];
			manifest ??= readFile(join(/* turbopackIgnore: true */ PATHS.data, "zsf-links", key + ".json"), "utf8")
				.then(text => JSON.parse(text) as Record<string, string>).catch(() => null);
			const links = await manifest;
			if (!links) return [];
			const sections: string[] = [];
			for (const [name, hash] of Object.entries(links)) {
				const chapter = /^chapters\/(\d+)_[\w-]+\.typ$/.exec(name)?.[1];
				if (!chapter || !headings.some(h => Number(h[1]) === Number(chapter))) continue;
				try {
					const bytes = await readFile(resolveSourcePath(join(/* turbopackIgnore: true */ dirname(file), name)));
					if (digest(bytes) !== hash) continue;
					const source = bytes.toString("utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
					for (const section of source.split(/(?=^={1,3} )/m)) {
						const title = /^== (.+?)\s*(?:<[^>]+>)?$/m.exec(section)?.[1]?.trim();
						const match = headings.find(h => Number(h[1]) === Number(chapter) && h[3]!.trim() === title);
						if (!match) continue;
						if (question.includes(`${match[1]}.${match[2]}`)) sections.unshift(section.trim());
						else sections.push(section.trim());
					}
				} catch { /* Missing or disallowed chapter: use only the PDF. */ }
			}
			return sections;
		},
	};
}
