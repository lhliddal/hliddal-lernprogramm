import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { pageMarkdown } from "./pdf-markdown.ts";
import type { SubjectSource } from "../../core/subjects.ts";
import { digest, editionStamp, registeredSource } from "../subjects.ts";
import { bookmarks, buildIndex, indexedSections, pageGuide, pageHeadings, readCopy, tableExcerpt, type Heading, type TypstSection } from "./pdf-index.ts";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PATHS } from "../../../config.ts";
import { resolveSourcePath } from "../tools/fs-shared.ts";
import { literalKey, openPdfBytes, type PdfTextCache } from "./pdf-ops.ts";

// Only explicitly registered course PDFs may have precomputed, local reading copies.
const recent = new Map<string, PdfTextCache>();

async function sourceCompanions(file: string, key: string, count: number, sourceKind?: SubjectSource["kind"], doc?: PDFDocumentProxy, signal?: AbortSignal) {
	const [index, copy] = await Promise.all([
		sourceKind === "typst" || sourceKind === "pdf" ? buildIndex(file, key, count) : undefined,
		sourceKind ? readCopy(key, count, doc, signal) : undefined,
	]);
	const kind = index ? "typst" : sourceKind;
	return { index, kind, copy };
}

export function distributed<T>(items: readonly T[], max: number): readonly T[] {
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
	const sections = index?.sections ?? [];
	const chapters = sections.filter(s => !s.number.includes("."));
	const headings = new Set<string>();
	for (const section of distributed(chapters.length ? chapters : sections, 18)) {
		headings.add(`S. ${section.page} · ${section.number.slice(0, 16)} ${section.title.slice(0, 100)}`);
	}
	const chapterPages = [...new Set((chapters.length ? chapters : sections).map(s => s.page))];
	if (!sections.length && copy) {
		for (const { page, title } of distributed(copy.outline.length ? copy.outline : copy.headings, 18)) {
			headings.add(`S. ${page} · ${title.slice(0, 100)}`);
			chapterPages.push(page);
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
			for (const { text: block } of await indexedSections(file, index, [page])) {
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
		if (text === undefined) {
			text = await doc.getPage(page).then(p => pageMarkdown(p)).catch(() => "");
		}
		const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
		const table = copy?.tables.find(t => t.page === page);
		if (table) {
			if (!chapterPages.length && headings.size < 18) headings.add(`${exact} · ${table.name.slice(0, 100)}`);
			add(definitions, table.columns.join(" | "), exact, 4);
		}
		if (!copy && !chapterPages.length) {
			for (const { title } of pageHeadings(new Map([[page, text]])).slice(0, 3)) {
				if (headings.size >= 18) break;
				headings.add(`${exact} · ${title.slice(0, 100)}`);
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
		const companions = await sourceCompanions(file, key, doc.numPages, source.kind, doc);
		const overview = await sourceOrientation(doc, file, companions);
		if (digest(await readFile(resolveSourcePath(source.path))) !== key) throw new Error("PDF changed during preparation.");
		return {
			kind: [companions.index && "Index", companions.copy && "Lesekopie"].filter(Boolean).join(" und ") || "PDF",
			...overview, digest: key,
		};
	} finally { await task.destroy(); }
}

export async function pdfSource(file: string, count: number, isolated: boolean, question = "", snapshotDigest?: string, doc?: PDFDocumentProxy, signal?: AbortSignal) {
	const key = snapshotDigest ?? digest(await readFile(file));
	// Do not mutate a shared edition until the final content check succeeds.
	const cached = isolated ? undefined : recent.get(key);
	const registration = isolated ? undefined : await registeredSource(file);
	// A newly linked PDF can use the same verified companion index as a
	// source registered explicitly as Typst in an older profile.
	const { index, kind, copy } = await sourceCompanions(file, key, count, registration?.kind, doc, signal);
	const edition: PdfTextCache = { count, text: new Map(copy?.text ?? cached?.text) };
	const uniqueTitles = (items: Heading[]) => {
		const seen = new Set<string>();
		return items.filter(h => {
			// Typst and the PDF outline can differ by a trailing section dot.
			const id = h.page + "/" + literalKey(h.title).replace(/^(\d+(?:\.\d+)*)\. /, "$1 ");
			if (seen.has(id)) return false;
			seen.add(id);
			return true;
		}).sort((a, b) => a.page - b.page);
	};
	const headings = uniqueTitles([
		...index?.sections.map(s => ({ page: s.page, title: `${s.number} ${s.title}`, depth: s.number.split(".").length - 1 })) ?? [],
		...copy?.outline ?? [],
		...copy?.headings ?? [],
	]);
	const guide = (text: Map<number, string>, titles: Heading[], focus: string, sample = false) =>
		pageGuide(text, copy?.tables ?? [], focus, titles, count, sample);
	let manifest: Promise<Record<string, string> | null> | undefined;
	return {
		edition, stamp: editionStamp(key), kind, label: registration?.label,
		headings, guide, indexed: !!copy,
		async navigation(text?: Map<number, string>) {
			if (copy || !doc) return headings;
			return uniqueTitles([...headings, ...await bookmarks(doc, signal), ...text ? pageHeadings(text) : []]);
		},
		get directory() {
			const rows = copy ? guide(copy.text, headings, question) : headings.map(h => `p${h.page} ${h.title}`);
			if (!rows.length) return;
			const complete = rows.join("\n");
			return complete.length <= 4000 ? complete : distributed(rows, 30).map(row => row.slice(0, 130)).join("\n");
		},
		// Filter only the model-facing view. Full pages stay available for search and follow-up reads.
		forExtraction(keys?: string[]) {
			if (!keys?.length || !copy?.tables.length) return edition;
			const text = new Map(edition.text);
			for (const table of copy.tables) text.set(table.page, tableExcerpt(table, keys));
			return { count, text };
		},
		async remember() {
			if (digest(await readFile(file)) !== key) throw new Error("PDF changed during reading. Please retry.");
			if (copy || isolated || count > 500) return;
			// A parallel read may have added other pages since this snapshot was opened.
			const text = new Map(recent.get(key)?.text);
			for (const [page, content] of edition.text) text.set(page, content);
			if ([...text.values()].reduce((n, content) => n + content.length, 0) > 2_000_000) return;
			recent.delete(key);
			recent.set(key, { count, text });
			if (recent.size > 8) recent.delete(recent.keys().next().value!);
		},
		async sections(pages: number[]) {
			if (isolated) return [];
			if (index) return indexedSections(file, index, pages);
			const starts = pages.flatMap(page =>
				[...(edition.text.get(page) ?? "").matchAll(/^(?:#+\s*)?(\d+)\.(\d+)\.?[ \t]+(.+)$/gm)]
					.map(m => ({ page, chapter: Number(m[1]), number: m[1] + "." + m[2], title: m[3]!.trim() })));
			if (!starts.length) return [];
			manifest ??= readFile(join(/* turbopackIgnore: true */ PATHS.data, "zsf-links", key + ".json"), "utf8")
				.then(text => JSON.parse(text) as Record<string, string>).catch(() => null);
			const links = await manifest;
			if (!links) return [];
			const sections: TypstSection[] = [];
			for (const [name, hash] of Object.entries(links)) {
				const chapter = /^chapters\/(\d+)_[\w-]+\.typ$/.exec(name)?.[1];
				if (!chapter || !starts.some(h => h.chapter === Number(chapter))) continue;
				try {
					const bytes = await readFile(resolveSourcePath(join(/* turbopackIgnore: true */ dirname(file), name)));
					if (digest(bytes) !== hash) continue;
					const source = bytes.toString("utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
					for (const section of source.split(/(?=^={1,3} )/m)) {
						const title = /^== (.+?)\s*(?:<[^>]+>)?$/m.exec(section)?.[1]?.trim();
						const match = starts.find(h => h.chapter === Number(chapter) && h.title === title);
						if (!match) continue;
						sections.push({ ...match, keywords: [], text: section.trim() });
					}
				} catch { /* Missing or disallowed chapter: use only the PDF. */ }
			}
			return sections;
		},
	};
}
