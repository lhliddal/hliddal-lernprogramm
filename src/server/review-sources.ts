import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { MAX_IMPORT_BYTES } from "../../lib/notes-import-limits.ts";
import { readSubjectCatalog } from "../agent/subjects.ts";
import { committedNoteParts, noteSourceId } from "../agent/subagents/note-sections.ts";
import { readNoteDocument } from "./note-document.ts";
import { resolvePolicy } from "../agent/tools/file-access.ts";
import { resolveSourcePath } from "../agent/tools/fs-shared.ts";
import type { DerivedGraph } from "../core/graph.ts";
import type { ExtractedProposition, GraphNode, NotesSource } from "../core/contracts/graph.ts";
import { readNoteExcerpts, saveNoteExcerpts } from "../store/note-excerpts.ts";
import { fileAccessPolicy } from "./file-access.ts";
import { stores } from "./stores.ts";

type Passage = { part: number; text: string };
const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();

// Names and aliases are search hints. Only return the document's own words,
// and only for an unambiguous passage within the available source material.
function excerpt(id: string, parts: Passage[], p: ExtractedProposition) {
	const anchors = [p.statement, ...p.aliases, p.name].map(normalize)
		.filter(s => s.length >= 5).sort((a, b) => b.length - a.length);
	for (const anchor of anchors) {
		const hits = parts.filter(({ text }) => text.includes(anchor));
		if (hits.length !== 1) continue;
		const { text, part } = hits[0]!;
		const index = text.indexOf(anchor);
		if (text.lastIndexOf(anchor) !== index) continue;
		const start = Math.max(0, index - 100);
		const location = part ? `Abschnitt ${part}` : `Textposition ${index + 1}`;
		return `Import ${id}, ${location} · ${text.slice(start, start + 650)}`;
	}
}

export function captureImportExcerpts(
	id: string, importedAt: string, part: number, chunk: string,
	propositions: ExtractedProposition[], resolved: ReadonlyMap<string, string>,
) {
	const parts = [{ part, text: normalize(chunk) }];
	const excerpts = new Map<string, string>();
	for (const p of propositions) {
		const node = resolved.get(p.id);
		if (!node || excerpts.has(node)) continue;
		const text = excerpt(id, parts, p);
		if (text) excerpts.set(node, text);
	}
	saveNoteExcerpts(id, importedAt, excerpts);
}

// A filename only selects candidates in the trusted subject catalogue. Never
// open a path from the graph. The exact converted import must match as well.
async function legacyParts(source: NotesSource, committed: Set<number> | undefined, signal?: AbortSignal): Promise<Passage[] | undefined> {
	if ((!source.sections && !source.contentFp) || source.id !== noteSourceId(source.filePath)) return;
	const name = basename(source.filePath).normalize();
	const paths = new Set(readSubjectCatalog().subjects
		.filter(s => !source.subject || s.id === source.subject)
		.flatMap(s => s.sources.filter(item => basename(item.path).normalize() === name).map(item => item.path)));
	if (paths.size !== 1) return;
	const path = resolveSourcePath([...paths][0]!, resolvePolicy(fileAccessPolicy()));
	const info = await stat(path);
	if (!info.isFile() || info.size > MAX_IMPORT_BYTES) return;
	const document = await readNoteDocument(new Uint8Array(await readFile(path, { signal })), signal, source);
	if (document.kind !== "notes" || !document.chunks) return;
	if (!source.sections) return [{ part: 0, text: normalize(document.text) }];
	return document.chunks.flatMap((chunk, i) => committed?.has(i + 1) ? [{ part: i + 1, text: normalize(chunk) }] : []);
}

export function importExcerptReader(graph: DerivedGraph, signal?: AbortSignal) {
	const nodes = new Map(graph.nodes.map(node => [node.id, node]));
	const sources = new Map(stores.graphStore.readSources().map(source => [source.id, source]));
	let committed: ReturnType<typeof committedNoteParts> | undefined;
	const cache = new Map<string, Map<string, string>>();
	const parts = new Map<string, Promise<Passage[] | undefined>>();
	let assertions: Map<string, GraphNode[]> | undefined;
	return async (id: string): Promise<string | undefined> => {
		const node = nodes.get(id);
		if (!node) return;
		const keys = [id, ...node.mergedIds ?? []];
		for (const { chatId } of node.provenance) {
			const source = sources.get(chatId);
			if (!source) continue;
			if (!cache.has(chatId)) cache.set(chatId, readNoteExcerpts(chatId, source.importedAt));
			const excerpts = cache.get(chatId)!;
			for (const key of keys) {
				const text = excerpts.get(key);
				if (text) return text;
			}
			committed ??= committedNoteParts([...sources.values()], stores.graphStore.readCheckpoints());
			if (source.sections && !committed.has(chatId)) continue;
			if (!parts.has(chatId)) parts.set(chatId, legacyParts(source, committed.get(chatId), signal).catch(() => {
				signal?.throwIfAborted(); // Missing or inaccessible originals provide no evidence.
				return undefined;
			}));
			const passages = await parts.get(chatId);
			if (!passages?.length) continue;
			// Reviewed nodes can combine aliases from different imports. Search
			// only the original assertions contributed by this file and edition.
			if (!assertions) {
				assertions = new Map();
				for (const row of stores.graphStore.readNodes()) {
					const rows = assertions.get(row.id) ?? [];
					rows.push(row);
					assertions.set(row.id, rows);
				}
			}
			for (const key of keys) for (const row of assertions.get(key) ?? []) {
				if (!(Date.parse(row.createdAt) >= Date.parse(source.importedAt)) || !row.provenance.some(point => point.chatId === chatId)) continue;
				const text = excerpt(chatId, passages, row);
				if (text) {
					excerpts.set(key, text);
					return text;
				}
			}
		}
	};
}
