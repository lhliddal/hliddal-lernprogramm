import React from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { CitationChip } from "../components/citation-chip.tsx";
import type { TutorCitation } from "../src/core/citations.ts";
import { CitationCommentEditor, commentDismissalOutcome, commentKeyAction } from "../components/citation-comment-editor.tsx";

(globalThis as Record<string, unknown>).React = React;

const citation: TutorCitation = { version: 1, chatId: "c", messageId: "m", text: "the derivatives multiply", start: 0, end: 24, prefix: "", suffix: "" };
function documentFor(node: React.ReactNode) {
	return parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;
}

describe("CitationChip", () => {
	it("composer variant offers the source and an add-comment pencil", () => {
		const document = documentFor(<CitationChip citation={citation} variant="composer" contentEditable={false} />);
		const buttons = [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
		assert.deepEqual(buttons, ["Zitat des Tutors anzeigen · the derivatives multiply", "Zitat kommentieren"]);
	});

	it("labels with the comment and switches the pencil to editing", () => {
		const document = documentFor(<CitationChip citation={{ ...citation, comment: "I thought they add" }} variant="composer" />);
		assert.match(document.body.textContent!, /I thought they add/);
		assert.ok(document.querySelector('button[aria-label="Kommentar bearbeiten"]'));
	});

	it("transcript variant has no pencil", () => {
		const document = documentFor(<CitationChip citation={citation} variant="transcript" />);
		assert.equal(document.querySelector('button[aria-label="Zitat kommentieren"]'), null);
		assert.ok(document.querySelector('[data-testid="citation-chip"]'));
	});
});

describe("CitationQuoteCard", () => {
	it("shows the full quote, the comment and a Go to source button", async () => {
		const { CitationQuoteCard } = await import("../components/citation-chip.tsx");
		const document = documentFor(<CitationQuoteCard citation={{ ...citation, text: "line one\nline two", comment: "why?" }} onOpenSource={() => {}} />);
		assert.equal(document.querySelector("blockquote")!.textContent, "line one\nline two");
		assert.match(document.body.textContent!, /why\?/);
		assert.equal(document.querySelector("button")!.textContent, "Zur Quelle");
	});
});

const key = (over: Partial<{ key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing: boolean }>) =>
	({ key: "a", shiftKey: false, metaKey: false, ctrlKey: false, isComposing: false, ...over });

describe("commentDismissalOutcome", () => {
	it("Escape always closes without saving", () => {
		assert.equal(commentDismissalOutcome({ reason: "escape", draft: "typed", saved: undefined }), "close");
	});
	it("commits typed text when dismissed by clicking away or leaving", () => {
		assert.equal(commentDismissalOutcome({ reason: "outside", draft: "typed", saved: undefined }), "commit");
		assert.equal(commentDismissalOutcome({ reason: "focus-out", draft: "edited", saved: "old" }), "commit");
	});
	it("closes when nothing changed", () => {
		assert.equal(commentDismissalOutcome({ reason: "outside", draft: null, saved: "old" }), "close");
		assert.equal(commentDismissalOutcome({ reason: "outside", draft: " old ", saved: "old" }), "close");
	});
	it("keeps the popover open instead of dropping an over-length draft", () => {
		assert.equal(commentDismissalOutcome({ reason: "outside", draft: "x".repeat(8_001), saved: undefined }), "keep-open");
	});
});

describe("commentKeyAction", () => {
	it("maps Enter, ⌘/Ctrl+Enter, Shift+Enter and Escape", () => {
		assert.equal(commentKeyAction(key({ key: "Enter" })), "save");
		assert.equal(commentKeyAction(key({ key: "Enter", metaKey: true })), "save-send");
		assert.equal(commentKeyAction(key({ key: "Enter", ctrlKey: true })), "save-send");
		assert.equal(commentKeyAction(key({ key: "Enter", shiftKey: true })), null);
		assert.equal(commentKeyAction(key({ key: "Escape" })), "cancel");
		assert.equal(commentKeyAction(key({ key: "Enter", isComposing: true })), null);
	});
});

describe("CitationCommentEditor", () => {
	it("renders the labelled textarea and both buttons", () => {
		const document = documentFor(<CitationCommentEditor initial={undefined} onDraftChange={() => {}} onSave={() => {}} onCancel={() => {}} />);
		const area = document.querySelector("textarea")!;
		assert.equal(area.getAttribute("aria-label"), "Auswahl kommentieren");
		assert.equal(area.getAttribute("placeholder"), "Kommentar hinzufügen (optional)…");
		assert.deepEqual([...document.querySelectorAll("button")].map((b) => b.textContent), ["Abbrechen", "Speichern"]);
	});
	it("blocks saving an over-length comment and says why", () => {
		const document = documentFor(<CitationCommentEditor initial={"x".repeat(8_001)} onDraftChange={() => {}} onSave={() => {}} onCancel={() => {}} />);
		const save = [...document.querySelectorAll("button")].at(-1)!;
		assert.equal(save.textContent, "Kommentar kürzen");
		assert.ok(save.hasAttribute("disabled"));
		assert.match(document.body.textContent!, /Kommentare dürfen höchstens 8’000 Zeichen enthalten\./);
	});
});
