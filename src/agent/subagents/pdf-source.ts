import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { documentToMarkdown } from "./pdf-markdown.ts";
import type { SubjectSource } from "../../core/subjects.ts";
import { digest, editionStamp, registeredSource } from "../subjects.ts";
import { buildIndex, indexedSections, readCopy, tableExcerpt } from "./pdf-index.ts";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PATHS } from "../../../config.ts";
import { resolveSourcePath } from "../tools/fs-shared.ts";
import { openPdfBytes, pdfInfo, type PdfInfo, type PdfTextCache } from "./pdf-ops.ts";

// Only explicitly registered course PDFs may have precomputed, local reading copies.
interface Edition extends PdfTextCache { info?: PdfInfo }
const recent = new Map<string, Edition>();

async function sourceCompanions(file: string, key: string, count: number, sourceKind?: SubjectSource["kind"], question = "", prepare = false) {
	const index = sourceKind === "typst" || sourceKind === "pdf" ? await buildIndex(file, key, prepare) : undefined;
	const kind = index ? "typst" : sourceKind;
	const copy = sourceKind ? await readCopy(key, count, question, prepare) : undefined;
	return { index, kind, copy };
}

function distributed<T>(items: readonly T[], max: number): readonly T[] {
	if (items.length <= max) return items;
	return Array.from({ length: max }, (_, i) => items[Math.round(i * (items.length - 1) / (max - 1))]!);
}

const notationTopic = /notation|schreibweise|zeichenkonvention|nomenklatur|symbolverzeichnis|formelzeichen|bezeichnung|symbols|conventions/i;
const definition = /\b(?:steht für|bezeichnet|bedeutet|denotes|defined as|wird mit|sei(?:en)?)\b|\bist .{1,24} (?:die|der|das) /i;
const relation = /[=≈≡≔∝]|\b(?:approx|equiv|prop)\b/u;

/** A source map for the first question. Typst only proves where a section
 * starts. Only text on a PDF page and the registered copy locate an excerpt
 * on that exact page. Never reconstruct split fractions or missing symbols. */
async function sourceOrientation(doc: PDFDocumentProxy, file: string, { index, copy }: Awaited<ReturnType<typeof sourceCompanions>>) {
	const sections = index?.sections.filter(s => s.page >= 1 && s.page <= doc.numPages) ?? [];
	const chapters = sections.filter(s => !s.number.includes("."));
	const headings = new Set<string>();
	for (const section of distributed(chapters.length ? chapters : sections, 18)) {
		headings.add(`S. ${section.page} · ${section.number.slice(0, 16)} ${section.title.slice(0, 100)}`);
	}
	const chapterPages = [...new Set((chapters.length ? chapters : sections).map(s => s.page))];
	if (!sections.length) {
		const outline = await doc.getOutline().catch(() => null);
		const roots = outline?.length === 1 && outline[0]!.items.length ? outline[0]!.items : outline ?? [];
		for (const item of distributed(roots, 18)) {
			try {
				const dest = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
				if (!dest?.length) continue;
				const page = 1 + (typeof dest[0] === "number" ? dest[0] : await doc.getPageIndex(dest[0]));
				if (page < 1 || page > doc.numPages) continue;
				headings.add(`S. ${page} · ${item.title.slice(0, 100)}`);
				chapterPages.push(page);
			} catch { /* An unresolved bookmark contributes no page reference. */ }
		}
	}
	const pageNumbers = Array.from({ length: doc.numPages }, (_, i) => i + 1);
	const targeted = sections.filter(s => notationTopic.test([s.title, ...s.keywords].join(" "))).map(s => s.page);
	const sample = [...new Set([
		...distributed([...new Set(targeted)], 2), ...distributed(chapterPages, 4),
		...distributed(pageNumbers, chapterPages.length ? 3 : 6),
	])];
	const definitions = new Map<string, string>();
	const formulas = new Map<string, string>();
	const excerpts = new Map<string, string>();
	const add = (items: Map<string, string>, line: string, location: string, max: number) => {
		const value = line.replace(/\s+/g, " ").trim();
		if (items.size < max && value && value.length <= 200 && !items.has(value)) items.set(value, location);
	};
	for (const page of sample) {
		const exact = `S. ${page}`;
		let haveFormula = false, haveDefinition = false;
		if (index) {
			const location = `Abschnitt ab S. ${page}, Typst`;
			for (const block of await indexedSections(file, index, page, "")) {
				// Keep complete, literal math spans from edition-matched chapters.
				if (!haveFormula) {
					const formula = [...block.matchAll(/\$([^$]*)\$/g)].find(m => m[0].length <= 200 && relation.test(m[1]!));
					if (formula) { add(formulas, formula[0], location, 5); haveFormula = true; }
				}
				if (!haveDefinition) {
					const note = block.slice(block.indexOf("\n") + 1).split(/\n\s*\n/).flatMap(paragraph => paragraph.trim().replace(/\s+/g, " ").split(/(?<=[.!?]) (?=[A-ZÄÖÜ$])/u))
						.find(sentence => sentence.length <= 200 && !/^[#=]/.test(sentence) && sentence.includes("$") && definition.test(sentence));
					if (note) { add(definitions, note, location, 4); haveDefinition = true; }
				}
				if (haveFormula && haveDefinition) break;
			}
		}

		let text = copy?.text.get(page);
		if (!text) {
			const [read] = await documentToMarkdown(doc, [page]).catch(() => []);
			text = read?.kind === "text" ? read.markdown : "";
		}
		const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
		const table = copy?.tables.find(t => t.page === page);
		if (table) {
			if (!chapterPages.length && headings.size < 18) headings.add(`${exact} · ${table.name.slice(0, 100)}`);
			add(definitions, table.columns.join(" | "), exact, 4);
		}
		if (!chapterPages.length) {
			const titles = lines.filter(line => /^#{1,3} |^(?:Kapitel |Chapter )?\d+(?:\.\d+)*\.?\s+\p{L}/u.test(line));
			for (const title of titles.slice(0, 3)) {
				if (headings.size >= 18) break;
				headings.add(`${exact} · ${title.replace(/^#+ /, "").slice(0, 100)}`);
			}
		}
		const note = lines.flatMap(line => line.split(/(?<=[.!?]) (?=[A-ZÄÖÜ])/u))
			.find(line => /^(?:[-*] )?[\p{L}$]/u.test(line) && (definition.test(line) || notationTopic.test(line) && /[:=]/.test(line)));
		if (!haveDefinition && note) add(definitions, note, exact, 4);
		const equation = lines.find(line => relation.test(line) && /\p{L}/u.test(line) && line.length <= 200);
		if (!haveFormula && equation) add(formulas, equation, exact, 5);
		const excerpt = lines.find(line => /\p{L}{3}/u.test(line) && line.length <= 200);
		if (excerpt) add(excerpts, excerpt, exact, 3);
	}
	const lines = [`${doc.numPages} PDF-Seiten. Textstichprobe auf S. ${[...sample].sort((a, b) => a - b).join(", ")}.`];
	if (headings.size) lines.push("Kapitel und Abschnitte", ...headings);
	else lines.push("Keine Kapitelüberschriften in der Stichprobe erkannt.");
	const append = (label: string, entries: Map<string, string>) => {
		if (entries.size) lines.push(label, ...[...entries].map(([value, location]) => `${location} · ${value}`));
	};
	append("Notation und Definitionen", definitions);
	append("Formelausschnitte", formulas);
	if (!definitions.size || !formulas.size) append("Weitere Textausschnitte", excerpts);
	if (!definitions.size) lines.push("Keine eindeutige Notation in der Stichprobe erkannt.");
	if (!formulas.size) lines.push("Keine eindeutigen Formeln in der Stichprobe erkannt.");
	lines.push("Bei der Anwendung Formeln, Indizes, Tabellen und Einheiten am Seitenbild prüfen.");
	const readable = !!(definitions.size || formulas.size || excerpts.size || headings.size);
	const limitation = !readable ? "kein lesbarer Text"
		: !headings.size && !definitions.size && !formulas.size ? "nur Textstichprobe"
		: !headings.size ? "keine Kapitel erkannt"
		: !definitions.size && !formulas.size ? "keine Notation erkannt" : undefined;
	return { orientation: lines.join("\n"), readable, limitation };
}

export async function prepareRegisteredPdf(source: SubjectSource) {
	const file = resolveSourcePath(source.path);
	const bytes = await readFile(file);
	const key = digest(bytes);
	const { doc, task } = await openPdfBytes(new Uint8Array(bytes));
	try {
		const companions = await sourceCompanions(file, key, doc.numPages, source.kind, "", true);
		const overview = await sourceOrientation(doc, file, companions);
		if (digest(await readFile(resolveSourcePath(source.path))) !== key) throw new Error("PDF changed during preparation.");
		return {
			kind: [companions.index && "Index", companions.copy && "Lesekopie"].filter(Boolean).join(" und ") || "PDF",
			...overview, digest: key,
		};
	} finally { await task.destroy(); }
}

export async function pdfSource(file: string, count: number, isolated: boolean, question = "") {
	const key = digest(await readFile(file));
	// Do not mutate a shared edition until the final content check succeeds.
	const cached = isolated ? undefined : recent.get(key);
	const registration = isolated ? undefined : await registeredSource(file);
	// A newly linked PDF can use the same verified companion index as a
	// source registered explicitly as Typst in an older profile.
	const { index, kind, copy } = await sourceCompanions(file, key, count, registration?.kind, question);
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
