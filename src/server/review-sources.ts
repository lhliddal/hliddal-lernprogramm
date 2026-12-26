import type { DerivedGraph } from "../core/graph.ts";
import type { ExtractedProposition } from "../core/contracts/graph.ts";
import type { RenderedPage } from "../agent/tools/local-pdf.ts";
import { readNoteExcerpts, readNotePage, saveNoteExcerpts } from "../store/note-excerpts.ts";
import { stores } from "./stores.ts";

const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();

// Names and aliases are search hints. Only return the document's own words,
// and only for an unambiguous passage within the available source material.
function excerpt(id: string, part: number, text: string, p: ExtractedProposition) {
	const anchors = [p.statement, ...p.aliases, p.name].map(normalize)
		.filter(s => s.length >= 5).sort((a, b) => b.length - a.length);
	for (const anchor of anchors) {
		const index = text.indexOf(anchor);
		if (index < 0 || text.lastIndexOf(anchor) !== index) continue;
		const start = Math.max(0, index - 100);
		return `Import ${id}, Abschnitt ${part} · ${text.slice(start, start + 650)}`;
	}
}

export function captureImportExcerpts(
	id: string, importedAt: string, part: number, chunk: string,
	propositions: ExtractedProposition[], resolved: ReadonlyMap<string, string>, image?: RenderedPage,
) {
	const passage = normalize(chunk);
	const excerpts: ReturnType<typeof readNoteExcerpts> = new Map();
	for (const p of propositions) {
		const node = resolved.get(p.id);
		if (!node || excerpts.has(node)) continue;
		const text = excerpt(id, part, passage, p);
		if (image) excerpts.set(node, { page: image.page, text });
		else if (text) excerpts.set(node, text);
	}
	saveNoteExcerpts(id, importedAt, excerpts, image);
}

export function importExcerptReader(graph: DerivedGraph) {
	const nodes = new Map(graph.nodes.map(node => [node.id, node]));
	const sources = new Map(stores.graphStore.readSources().map(source => [source.id, source]));
	const cache = new Map<string, ReturnType<typeof readNoteExcerpts>>();
	return async (id: string) => {
		const node = nodes.get(id);
		if (!node) return;
		const keys = [id, ...node.mergedIds ?? []];
		for (const { chatId } of node.provenance) {
			const source = sources.get(chatId);
			if (!source) continue;
			if (!cache.has(chatId)) cache.set(chatId, readNoteExcerpts(chatId, source.importedAt));
			const excerpts = cache.get(chatId)!;
			for (const key of keys) {
				const entry = excerpts.get(key);
				if (typeof entry === "string") return entry;
				if (entry) return {
					text: entry.text, key: chatId + "/" + entry.page,
					load: () => readNotePage(chatId, source.importedAt, entry.page),
				};
			}
		}
	};
}
