import type { DerivedGraph } from "../core/graph.ts";
import type { ExtractedProposition } from "../core/contracts/graph.ts";
import { readNoteExcerpts, saveNoteExcerpts } from "../store/note-excerpts.ts";
import { stores } from "./stores.ts";

// Persist only short windows of the converted input. The extractor's aliases
// are search hints, never evidence themselves. Skip ambiguous matches.
export function captureImportExcerpts(
	id: string, importedAt: string, part: number, chunk: string,
	propositions: ExtractedProposition[], resolved: ReadonlyMap<string, string>,
) {
	const text = chunk.replace(/\s+/gu, " ");
	const excerpts = new Map<string, string>();
	for (const p of propositions) {
		const node = resolved.get(p.id);
		if (!node || excerpts.has(node)) continue;
		const anchors = [p.statement, ...p.aliases, p.name].map(s => s.replace(/\s+/gu, " ").trim())
			.filter(s => s.length >= 5).sort((a, b) => b.length - a.length);
		for (const anchor of anchors) {
			const index = text.indexOf(anchor);
			if (index < 0 || text.lastIndexOf(anchor) !== index) continue;
			const start = Math.max(0, index - 100);
			excerpts.set(node, `Import ${id}, Abschnitt ${part} · ${text.slice(start, start + 650)}`);
			break;
		}
	}
	saveNoteExcerpts(id, importedAt, excerpts);
}

export function importExcerptReader(graph: DerivedGraph) {
	const nodes = new Map(graph.nodes.map(node => [node.id, node]));
	const sources = new Map(stores.graphStore.readSources().map(source => [source.id, source.importedAt]));
	const cache = new Map<string, Map<string, string>>();
	return (id: string): string | undefined => {
		const node = nodes.get(id);
		if (!node) return;
		for (const { chatId } of node.provenance) {
			const importedAt = sources.get(chatId);
			if (!importedAt) continue;
			if (!cache.has(chatId)) cache.set(chatId, readNoteExcerpts(chatId, importedAt));
			const excerpts = cache.get(chatId)!;
			for (const key of [id, ...node.mergedIds ?? []]) {
				const text = excerpts.get(key);
				if (text) return text;
			}
		}
	};
}
