/**
 * The auto-title's smart truncation (owner, 2026-10-06): the cut snaps to
 * a word boundary at or under TITLE_MAX_CHARS (72); a single word longer
 * than the cap splits at the cap. Pure seam: titleFromPrompt in
 * core/contracts/graph.ts, applied server-side at chat creation (the one
 * seam — home and both drafts post raw text; the route derives).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { TITLE_MAX_CHARS, titleFromPrompt } from "../src/core/contracts/graph.ts";
import { quoteFilePath } from "../src/core/file-paths.ts";

describe("titleFromPrompt (smart truncation)", () => {
	it("uses the learner's text when the prompt includes a file attachment", () => {
		const attachment = quoteFilePath("/Users/learner/Documents/Control Systems/course.pdf");
		assert.equal(titleFromPrompt(`${attachment} bringe mir kapitel 2.4 bei`), "Kapitel 2.4");
		assert.equal(titleFromPrompt(`Kapitel ${attachment} 2.4`), "Kapitel 2.4");
		assert.equal(titleFromPrompt("bringe mir 2.5 bei", "Control Systems I"), "Control Systems I · Kapitel 2.5");
		assert.equal(titleFromPrompt("Erkläre mir die Matrixexponentialfunktion. Verwende dabei die hinterlegte Formelsammlung."), "Matrixexponentialfunktion.");
		assert.equal(titleFromPrompt(attachment), "course.pdf");
	});

	it("short prompts pass through untouched — no ellipsis, whitespace collapsed", () => {
		assert.equal(titleFromPrompt("Relational databases"), "Relational databases");
		assert.equal(titleFromPrompt("line one\nline two\ttabbed"), "line one line two tabbed");
	});

	it("exactly at the cap: unchanged, no ellipsis", () => {
		const exact = "a".repeat(TITLE_MAX_CHARS);
		assert.equal(titleFromPrompt(exact), exact);
	});

	it("over the cap: the cut snaps to the last word boundary under it", () => {
		// > 72 chars total so truncation actually fires.
		const words = ["teach", "me", "the", "relational", "model", "and", "its", "information", "principle", "underlying", "everything", "please"];
		const joined = words.join(" "); // 10 words, > 72 chars
		const out = titleFromPrompt(joined);
		assert.ok(out.endsWith("…"), "marks the truncation");
		assert.ok(!out.slice(0, -1).endsWith(" "), "… attaches directly to the kept word");
		// The kept prefix is a prefix of the original at a word boundary:
		const kept = out.slice(0, -1);
		assert.ok(joined.startsWith(kept));
		assert.ok(kept.length <= TITLE_MAX_CHARS);
		assert.equal(joined[kept.length], " ", "the cut dropped a whole word, never half of one");
	});

	it("boundary landing exactly at the cap is a clean cut (no mid-word split)", () => {
		const first = "b".repeat(TITLE_MAX_CHARS); // fills the cap exactly
		const prompt = `${first} then more words after it`;
		const out = titleFromPrompt(prompt);
		assert.equal(out, `${first}…`);
	});

	it("a single word longer than the cap splits at the cap", () => {
		const giant = "x".repeat(TITLE_MAX_CHARS + 30);
		assert.equal(titleFromPrompt(giant), `${"x".repeat(TITLE_MAX_CHARS)}…`);
	});

	it("a long word splits between whole characters, never inside an emoji", () => {
		const out = titleFromPrompt(`a${"😀".repeat(40)}`);
		assert.equal(out, `a${"😀".repeat(35)}…`, "the last emoji that does not fit is dropped whole");
		assert.ok(out.isWellFormed(), "no lone surrogate");
		const family = "👨‍👩‍👧‍👦"; // one character, 11 UTF-16 units
		assert.equal(titleFromPrompt(family.repeat(10)), `${family.repeat(6)}…`);
	});

	it("a first character longer than the cap leaves an empty title for the caller's default", () => {
		assert.equal(titleFromPrompt(`a${"\u0301".repeat(TITLE_MAX_CHARS + 10)}`), "");
	});

	it("the kept title never carries a trailing space", () => {
		const prompt = `${"c".repeat(60)}  ${"d".repeat(60)}`; // collapses to one space
		const out = titleFromPrompt(prompt);
		assert.ok(!out.slice(0, -1).endsWith(" "));
		assert.ok(out.endsWith("…"));
	});
});

it("keeps the subject prefix even when its letters occur inside the topic", () => {
	assert.equal(titleFromPrompt("Netzwerke", "ET"), "ET · Netzwerke");
});
