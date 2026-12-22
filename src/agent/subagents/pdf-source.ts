import { digest, registeredSource } from "../subjects.ts";
import { buildIndex, indexedSections, readCopy } from "./pdf-index.ts";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PATHS } from "../../../config.ts";
import { resolveSourcePath } from "../tools/fs-shared.ts";
import { pdfInfo, type PdfInfo, type PdfTextCache } from "./pdf-ops.ts";

// Only explicitly registered course PDFs may have precomputed, local reading copies.
interface Edition extends PdfTextCache { info?: PdfInfo }
const recent = new Map<string, Edition>();

export async function pdfSource(file: string, count: number, isolated: boolean) {
	const key = digest(await readFile(file));
	// Do not mutate a shared edition until the final content check succeeds.
	const cached = isolated ? undefined : recent.get(key);
	const kind = isolated ? undefined : await registeredSource(file);
	const index = kind === "typst" ? await buildIndex(file, key) : undefined;
	const copy = kind === "pdf" || kind === "tables" ? await readCopy(key, count) : undefined;
	const edition: Edition = { count, text: new Map(copy?.text ?? cached?.text), info: copy?.info ?? cached?.info };
	let manifest: Promise<Record<string, string> | null> | undefined;
	return {
		edition, stamp: key.slice(0, 12), forceVisual: !!kind,
		directory: index?.sections.map(s => `${s.number} ${s.title} p${s.page} (${s.x}, ${s.y})`).join("\n") ?? copy?.tables.join("\n"),
		async info() {
			edition.info ??= await pdfInfo(file);
			return { ...edition.info, path: file };
		},
		async remember() {
			if (digest(await readFile(file)) !== key) {
				recent.delete(key);
				throw new Error("PDF changed during reading. Please retry.");
			}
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
