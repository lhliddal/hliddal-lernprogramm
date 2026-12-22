import { collectCitations, type TutorCitation } from "./citations.ts";
import { parseFilePaths } from "./file-paths.ts";

/** A lossless projection of learner text into the composer's atomic tokens:
 *  quoted file paths and tutor citations. A citation wins over anything
 *  that looks like a path inside its link. */
export type ComposerToken =
	| { kind: "text"; text: string; start: number; end: number }
	| { kind: "path"; text: string; path: string; start: number; end: number }
	| { kind: "citation"; text: string; citation: TutorCitation; start: number; end: number };

export function parseComposerTokens(text: string): ComposerToken[] {
	const tokens: ComposerToken[] = [];
	let cursor = 0;
	const gap = (end: number) => {
		if (end <= cursor) return;
		for (const part of parseFilePaths(text.slice(cursor, end))) {
			tokens.push({ ...part, start: part.start + cursor, end: part.end + cursor });
		}
	};
	for (const occurrence of collectCitations(text)) {
		gap(occurrence.start);
		tokens.push({ kind: "citation", text: occurrence.source, citation: occurrence.citation, start: occurrence.start, end: occurrence.end });
		cursor = occurrence.end;
	}
	gap(text.length);
	return tokens;
}

/** Only learner-authored prose can request a mode. Keep the original prompt for delivery. */
export function learnerProse(text: string): string {
	const prose = text.includes("`") || text.includes("lh-citation:")
		? parseComposerTokens(text).map(token => token.kind === "text" ? token.text : " ").join("")
		: text;
	return prose.replace(/\s+/g, " ").trim();
}
