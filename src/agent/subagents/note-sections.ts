import { createHash } from "node:crypto";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function noteSourceId(filePath: string) {
	return `src_${hash(filePath).slice(0, 12)}`;
}

export function noteSections(chunks: string[]) {
	return { count: chunks.length, digest: hash(JSON.stringify(chunks)) };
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
