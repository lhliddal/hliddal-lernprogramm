import type { NotesSource, SessionCheckpoint } from "../../core/contracts/graph.ts";
import { digest } from "../subjects.ts";

export function noteSourceId(filePath: string) {
	return `src_${digest(filePath).slice(0, 12)}`;
}

export function noteSections(chunks: string[]) {
	return { count: chunks.length, digest: digest(JSON.stringify(chunks)) };
}

/** Chunk the notes text under the same budget the chat path uses
 * (owner, 2026-09-28: the whole-file-in-one-call design collapsed a
 * weak model — 26 propositions, structure bleed mid-emission).
 * Greedy by line, chars/4 like every other estimate in the app; a
 * single over-budget line rides alone (never split a line). */
export function chunkNotes(text: string, budget: number): string[] {
	if (text.trim().length === 0) return [];
	const out: string[] = [];
	let current = "";
	for (const line of text.split("\n")) {
		const candidate = current.length === 0 ? line : current + "\n" + line;
		if (current.length > 0 && Math.ceil(candidate.length / 4) > budget) {
			out.push(current);
			current = line;
		} else {
			current = candidate;
		}
	}
	if (current.trim().length > 0) out.push(current);
	return out;
}

/** A restart, review and the progress display must agree on which parts of
 * a source were committed during this particular import. */
export function committedNoteParts(sources: Pick<NotesSource, "id" | "importedAt">[], checkpoints: readonly SessionCheckpoint[]) {
	const current = new Map(sources.map(source => [source.id, source.importedAt]));
	const parts = new Map<string, Set<number>>();
	for (const row of checkpoints) {
		if (!row.notesPart || current.get(row.chatId) !== row.foldedAt) continue;
		const set = parts.get(row.chatId) ?? new Set<number>();
		set.add(row.notesPart);
		parts.set(row.chatId, set);
	}
	return parts;
}
