import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { MAX_IMPORT_BYTES } from "../../lib/notes-import-limits.ts";
import { digest, readSubjectCatalog } from "../agent/subjects.ts";
import { chunkNotes, noteSections, noteSourceId } from "../agent/subagents/note-sections.ts";
import { readCopy } from "../agent/subagents/pdf-index.ts";
import { documentToMarkdown, joinPages } from "../agent/subagents/pdf-markdown.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { resolvePolicy } from "../agent/tools/file-access.ts";
import { resolveSourcePath } from "../agent/tools/fs-shared.ts";
import type { DerivedGraph } from "../core/graph.ts";
import type { ExtractedProposition, GraphNode, NotesSource } from "../core/contracts/graph.ts";
import { FACTORY_SETTINGS } from "../core/settings.ts";
import { readNoteExcerpts, saveNoteExcerpts } from "../store/note-excerpts.ts";
import { fileAccessPolicy } from "./file-access.ts";
import { effectiveSettings, stores } from "./stores.ts";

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
async function legacyParts(source: NotesSource, signal?: AbortSignal): Promise<Passage[] | undefined> {
	if ((!source.sections && !source.contentFp) || source.id !== noteSourceId(source.filePath)) return;
	const name = basename(source.filePath).normalize();
	const paths = new Set(readSubjectCatalog().subjects
		.filter(s => !source.subject || s.id === source.subject)
		.flatMap(s => s.sources.filter(item => basename(item.path).normalize() === name).map(item => item.path)));
	if (paths.size !== 1) return;
	const path = resolveSourcePath([...paths][0]!, resolvePolicy(fileAccessPolicy()));
	const info = await stat(path);
	if (!info.isFile() || info.size > MAX_IMPORT_BYTES) return;
	const bytes = await readFile(path, { signal });
	const verify = (text: string) => {
		if (!source.sections) {
			// Pre-section imports used the first 16 hex digits of the text SHA-256.
			if (source.contentFp === digest(text).slice(0, 16)) return [{ part: 0, text: normalize(text) }];
			return;
		}
		for (const budget of new Set([effectiveSettings().graph.extractionChunkTokens, FACTORY_SETTINGS.graph.extractionChunkTokens])) {
			const chunks = chunkNotes(text, budget);
			if (chunks.length !== source.sections.count || noteSections(chunks).digest !== source.sections.digest) continue;
			const committed = new Set(stores.graphStore.readCheckpoints()
				.filter(row => row.chatId === source.id && row.foldedAt === source.importedAt).map(row => row.notesPart));
			return chunks.flatMap((chunk, i) => committed.has(i + 1) ? [{ part: i + 1, text: normalize(chunk) }] : []);
		}
	};
	if (bytes.toString("utf8", 0, 5) !== "%PDF-") return verify(new TextDecoder().decode(bytes));
	const key = digest(bytes);
	const { doc, task } = await openPdfBytes(new Uint8Array(bytes), signal);
	try {
		if (doc.numPages > 1000) return;
		const copy = await readCopy(key, doc.numPages);
		if (copy) {
			const parts = verify(joinPages([...copy.text].flatMap(([number, markdown]) =>
				markdown ? [{ kind: "text" as const, number, markdown }] : [])));
			if (parts) return parts;
		}
		return verify(joinPages(await documentToMarkdown(doc, undefined, signal)));
	} finally { await task.destroy(); }
}

export function importExcerptReader(graph: DerivedGraph, signal?: AbortSignal) {
	const nodes = new Map(graph.nodes.map(node => [node.id, node]));
	const sources = new Map(stores.graphStore.readSources().map(source => [source.id, source]));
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
			if (!parts.has(chatId)) parts.set(chatId, legacyParts(source, signal).catch(() => {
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
