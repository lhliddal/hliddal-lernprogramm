import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PATHS } from "../../../config.ts";
import { resolveSourcePath } from "../tools/fs-shared.ts";
import { pdfInfo, type PdfInfo, type PdfTextCache } from "./pdf-ops.ts";

// Keep at most eight editions across chats. Never persist private text, images or model output.
interface Edition extends PdfTextCache { info?: PdfInfo }
const recent = new Map<string, Edition>();
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export async function pdfSource(file: string, count: number, isolated: boolean) {
	const key = digest(await readFile(file));
	// Do not mutate a shared edition until the final content check succeeds.
	const cached = isolated ? undefined : recent.get(key);
	const edition: Edition = { count, text: new Map(cached?.text), info: cached?.info };
	let manifest: Promise<Record<string, string> | null> | undefined;
	return {
		edition,
		async info() {
			edition.info ??= await pdfInfo(file);
			return { ...edition.info, path: file };
		},
		async remember() {
			if (digest(await readFile(file)) !== key) {
				recent.delete(key);
				throw new Error("PDF changed during reading. Please retry.");
			}
			if (isolated || count > 500 || [...edition.text.values()].reduce((n, text) => n + text.length, 0) > 2_000_000) return;
			recent.delete(key);
			recent.set(key, edition);
			if (recent.size > 8) recent.delete(recent.keys().next().value!);
		},
		async sections(page: string, question: string) {
			if (isolated) return [];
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
