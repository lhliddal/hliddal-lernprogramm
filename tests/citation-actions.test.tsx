import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { compactAnswerForModel, type QuestionAnswerData } from "../src/core/question-core.ts";
import { serializeCitation, parseCitationHref } from "../src/core/citations.ts";
import { asAgentMessages, newThinkingMessage, toLlmMessages } from "../src/core/native-messages.ts";
import { createCiteAction, type CitationEditTarget } from "../components/citation-actions.ts";
import { INSERT_CITATION_EVENT, type InsertCitationDetail } from "../components/path-input.tsx";
import { ReadingThinkingField } from "../components/reading-thinking.tsx";
import type { CapturedSelection } from "../components/selection-text.ts";
import { citationPulseSteps, citationSourceHref, revealPlan } from "../components/citation-source.ts";

const selector = { text: "Continuity preserves limits.", start: 0, end: 27, prefix: "", suffix: "" };
const link = serializeCitation({ ...selector, version: 1, chatId: "chat", messageId: "lesson", comment: "Why?" });
const answer: QuestionAnswerData = { kind: "quiz", questionText: "Which?", dontKnow: false, answers: [], answeredAt: "2026-11-05T00:00:00Z",
	text: link, thinking: link, readingThinking: link };

describe("Cite in learner thinking fields", () => {
	it("keeps the stored answer raw, but expands each learner-authored model field before JSON encoding", () => {
		const before = structuredClone(answer);
		const compact = compactAnswerForModel(answer);
		for (const key of ["text", "thinking", "thinkingWhileReading"]) {
			assert.match(String(compact[key]), /tutor-quote-1/);
			assert.match(String(compact[key]), /Continuity preserves limits/);
			assert.doesNotMatch(String(compact[key]), /lh-citation:/);
		}
		assert.deepEqual(JSON.parse(JSON.stringify(compact)), compact, "expanded quote blocks remain valid JSON string values");
		assert.deepEqual(answer, before, "citation links remain the durable representation");
	});
	it("expands citations in practice thinking without rewriting the custom message", () => {
		const marker = newThinkingMessage("problem", `My reasoning: ${link}`);
		const before = structuredClone(marker);
		const wire = toLlmMessages(asAgentMessages([marker]));
		assert.equal(wire[0]!.role, "user");
		assert.match(JSON.stringify(wire), /tutor-quote-1/);
		assert.doesNotMatch(JSON.stringify(wire), /lh-citation:/);
		assert.deepEqual(marker, before);
	});
	it("inserts through the chosen thinking host and retains that exact host for comment editing", () => {
		const { document } = parseHTML('<html><body><div data-file-path-input="" contenteditable="true"></div></body></html>');
		const input = document.querySelector<HTMLElement>("div")!;
		let target: CitationEditTarget | undefined;
		input.addEventListener(INSERT_CITATION_EVENT, (event) => {
			const detail = (event as CustomEvent<InsertCitationDetail>).detail;
			detail.onInserted?.({ start: 0, end: detail.link.length, spaceBefore: false, spaceAfter: false });
		});
		const action = createCiteAction({ chatId: "chat", composer: () => input, openEditor: (value) => { target = value; } });
		const capture = { viewport: document.body, messageId: "lesson", selector, range: document.createRange() };
		assert.deepEqual(action.availability(capture), { disabledLabel: null, busy: false });
		assert.equal(action.invoke(capture), true);
		assert.equal(target?.input, input);
		assert.match(target!.link, /lh-citation:/);
	});
	it("hands the raw citation link to the shared chip-input engine in reading thinking", () => {
		const markup = renderToStaticMarkup(<ReadingThinkingField value={link} revision={0} onChange={() => {}} claim={false} />);
		const doc = parseHTML(`<html><body>${markup}</body></html>`).document;
		const input = doc.querySelector('[data-file-path-input]')!;
		assert.match(input.textContent!, /Tutor quote/);
		assert.doesNotMatch(input.textContent!, /Continuity preserves limits/);
		// PathInput materializes atomic DOM chips on mount, not during SSR.
		// The isolated browser check exercises that mounted behavior.
		assert.equal(input.textContent, link);
	});
});

const capture = (text: string): CapturedSelection => ({ viewport: {} as Element, messageId: "m9", range: {} as Range, selector: { text, start: 0, end: text.length, prefix: "", suffix: "" } });

describe("createCiteAction", () => {
	it("inserts the citation link into the composer and opens the comment editor", () => {
		const { document } = parseHTML("<html><body><div id='c'></div></body></html>");
		const composer = document.getElementById("c")! as unknown as HTMLElement;
		const seen: unknown[] = [];
		composer.addEventListener(INSERT_CITATION_EVENT, (event) => {
			const detail = (event as CustomEvent).detail;
			seen.push(parseCitationHref(detail.link.slice(detail.link.indexOf("(") + 1, -1)));
			detail.onInserted({ start: 3, end: 3 + detail.link.length, spaceBefore: true, spaceAfter: true });
		});
		const opened: unknown[] = [];
		const action = createCiteAction({ chatId: "c1", composer: () => composer, openEditor: (target) => opened.push(target) });
		assert.equal(action.name, "Zitieren");
		assert.equal(action.ariaLabel, "Auswahl in der Eingabe zitieren");
		assert.equal(action.invoke(capture("the chain")), true);
		assert.deepEqual(seen, [{ version: 1, chatId: "c1", messageId: "m9", text: "the chain", start: 0, end: 9, prefix: "", suffix: "" }]);
		assert.equal((opened[0] as { fresh: { start: number } }).fresh.start, 3);
	});

	it("is hidden without a mounted composer and disabled over the length limit", () => {
		const action = createCiteAction({ chatId: "c1", composer: () => null, openEditor: () => {} });
		assert.equal(action.availability(capture("x")), null);
		assert.equal(action.invoke(capture("x")), false);
		const visible = createCiteAction({ chatId: "c1", composer: () => ({} as HTMLElement), openEditor: () => {} });
		assert.equal(visible.availability(capture("x".repeat(8_001)))?.disabledLabel, "Shorten selection");
		assert.equal(visible.invoke(capture("x".repeat(8_001))), false);
		assert.equal(visible.availability(capture("x"))?.disabledLabel, null);
	});
});

describe("revealPlan", () => {
	it("navigates to a citation from another chat", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "b", rangeFound: true, messageFound: true }), "navigate");
	});
	it("highlights the quote when it can be re-found", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "a", rangeFound: true, messageFound: true }), "highlight");
	});
	it("falls back to the message when the quote changed", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "a", rangeFound: false, messageFound: true }), "message");
	});
	it("does nothing when the message is gone", () => {
		assert.equal(revealPlan({ citationChatId: "a", currentChatId: "a", rangeFound: false, messageFound: false }), "missing");
	});
});

describe("compact citation reveal", () => {
	it("uses exactly two quick pulses and no prolonged final hold", () => {
		assert.deepEqual(citationPulseSteps(false), [[true, 0], [false, 250], [true, 500], [false, 750]]);
	});
	it("respects reduced motion with one short steady highlight", () => {
		assert.deepEqual(citationPulseSteps(true), [[true, 0], [false, 750]]);
	});
});

describe("citationSourceHref", () => {
	it("is the existing message-anchor link into the citation's chat", () => {
		assert.equal(citationSourceHref({ chatId: "c 1", messageId: "m/2" }), "/chat/c%201#message-m%2F2");
	});
});
