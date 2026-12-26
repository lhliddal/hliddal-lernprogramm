import React from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer, enterAction } from "../components/composer.tsx";
import { renderWithInteractionLayers as renderWithLayers } from "./interaction-layer-render.tsx";
import { parseHTML } from "linkedom";
import { ComposerSetup, NodePickerControl } from "../components/composer-actions.tsx";
import { ZeroKeysPill } from "../components/setup-cta.tsx";
import { HybridControls, HYBRID_DEFAULTS } from "../components/hybrid-controls.tsx";
import { DraftShell } from "../components/new-session.tsx";
import { ReadingThinkingField } from "../components/reading-thinking.tsx";
import { ModelControl } from "../components/model-picker.tsx";

/**
 * Composer render tests — the chat input row (content only; the persistent
 * rounded shell lives in the chat view's overlay so it can morph into the
 * question dock without remounting).
 *
 * Same tsx classic-JSX shim as render-cards.test.tsx.
 */

(globalThis as Record<string, unknown>).React = React;

function render(
	opts: { busy?: boolean; canSend?: boolean; placeholder?: string; nextProblem?: boolean } = {},
) {
	return renderToStaticMarkup(
		<Composer
			busy={opts.busy ?? false}
			value=""
			onChange={() => {}}
			onSend={() => {}}
			onStop={() => {}}
			canSend={opts.canSend ?? true}
			{...(opts.placeholder ? { placeholder: opts.placeholder } : {})}
			{...(opts.nextProblem ? { nextProblem: true, onNext: () => {} } : {})}
		/>,
	);
}

describe("Composer", () => {
	it("shows the discovered generation of the selected Claude Code alias", () => {
		const html = renderWithLayers(<ModelControl seed={{
			model: { provider: "claude-code", id: "opus" }, name: "Opus 5.6",
		}} />);
		assert.match(html, /Opus 5\.6/);
	});

	it("chat placeholder + send button", () => {
		const html = render();
		assert.match(html, /Frage, antworte oder gib die Richtung vor/, "the default — active sessions");
		assert.ok(html.includes('aria-label="Senden"'), "send button present");
	});

	it("placeholder is overridable — the new-session page asks the graph view's question", () => {
		const html = render({ placeholder: "Was möchtest du lernen?" });
		assert.match(html, /Was möchtest du lernen\?/);
		assert.ok(!html.includes("Ask, answer"), "the session placeholder must not ride along");
	});

	it("busy with text: the button STAYS Send (click = steer); busy and empty: it becomes Stop", () => {
		const steering = render({ busy: true, canSend: true });
		assert.ok(steering.includes('aria-label="Senden"'), "the steer affordance is clickable mid-turn");
		assert.ok(!steering.includes('aria-label="Stopp"'), "no morph while there is text to steer with");
		const idleStop = render({ busy: true, canSend: false });
		assert.ok(idleStop.includes('aria-label="Stopp"'), "empty composer: stop replaces send while streaming");
	});

	it("send button radius is 10px = 25% of the 40px button (concentric with the shell)", () => {
		const html = render();
		assert.ok(html.includes("rounded-[10px]"), "send radius = shell radius − row padding");
		assert.ok(html.includes("size-10"), "40px send button (10px = 25%)");
	});

	it("disabled when nothing to send", () => {
		const html = render({ canSend: false });
		assert.ok(/aria-label="Senden"[^>]*disabled|disabled[^>]*aria-label="Senden"/.test(html), "send disabled");
	});

	it("THE NEXT MORPH (owner round 16 refinement): empty composer in the pause → wide green Next problem", () => {
		const html = render({ canSend: false, nextProblem: true });
		assert.ok(html.includes('data-testid="next-problem-button"'), "the morphed button");
		assert.match(html, /Nächste Aufgabe/, "the label");
		assert.ok(html.includes("bg-success"), "green — the correct-answer register");
		assert.ok(!html.includes('aria-label="Senden"'), "the square send is gone in the pause");
	});

	it("typing anything returns the regular send button (canSend outranks the morph)", () => {
		const html = render({ canSend: true, nextProblem: true });
		assert.ok(html.includes('aria-label="Senden"'), "regular send while there is text");
		assert.ok(!html.includes('data-testid="next-problem-button"'), "no next morph with text typed");
	});

	it("busy outranks the morph — stop stays reachable", () => {
		const html = render({ busy: true, canSend: false, nextProblem: true });
		assert.ok(html.includes('aria-label="Stopp"'), "stop wins the empty lane mid-turn");
		assert.ok(!html.includes('data-testid="next-problem-button"'), "no next morph mid-turn");
	});
});

describe("enterAction", () => {
	it("busy stream with text: Enter submits the message", () => {
		assert.equal(enterAction({ busy: true, canSend: true }), "send");
	});

	it("busy stream, empty composer: Enter leaves the answer running", () => {
		assert.equal(enterAction({ busy: true, canSend: false }), "none");
	});

	it("idle: send when there is the text, nothing when there is not", () => {
		assert.equal(enterAction({ busy: false, canSend: true }), "send");
		assert.equal(enterAction({ busy: false, canSend: false }), "none");
	});

	it("the practice pause (owner round 16): Enter on an EMPTY composer fires the move-on signal", () => {
		assert.equal(enterAction({ busy: false, canSend: false, nextProblem: true }), "next");
	});

	it("typing anything outranks the pause — text makes Enter a send again", () => {
		assert.equal(enterAction({ busy: false, canSend: true, nextProblem: true }), "send");
	});

	it("busy outranks the pause — steering and Stop keep their lanes", () => {
		assert.equal(enterAction({ busy: true, canSend: false, nextProblem: true }), "none");
		assert.equal(enterAction({ busy: true, canSend: true, nextProblem: true }), "send");
	});
});

const modelSetup = <button data-testid="setup-cta">Modelle einrichten</button>;
const keySetup = <ZeroKeysPill inline onOpen={() => {}} />;
function documentFor(node: React.ReactNode) {
	return parseHTML(`<html><body>${renderWithLayers(node)}</body></html>`).document;
}

describe("composer action row", () => {
	it("renders nothing when setup is complete", () => {
		assert.equal(renderWithLayers(<ComposerSetup setup={false} />), "");
	});

	for (const [label, setup] of [["provider key", keySetup], ["models", modelSetup]] as const) {
		it(`${label}: setup-only stays centered`, () => {
			const document = documentFor(<ComposerSetup setup={setup} />);
			const row = document.querySelector('[data-testid="composer-actions"]')!;
			assert.ok(row.classList.contains("justify-center"));
			assert.equal(row.children.length, 1);
			assert.equal(row.firstElementChild!.tagName, "BUTTON", "setup must not reserve a nested full-width row");
		});

		it(`${label}: nodes sit beside the subject, separate from setup`, () => {
			const document = documentFor(<DraftShell busy={false} text="" onChange={() => {}} onSend={() => {}} mode="practice" setupCta={setup}
				learningControls={picker => <HybridControls value={HYBRID_DEFAULTS} onChange={() => {}} onIsolate={() => {}}>{picker}</HybridControls>} />);
			const chip = document.querySelector('[data-testid="practice-props-chip"]')!;
			assert.equal(chip.textContent, "Knoten wählen");
			assert.equal(chip.closest('[data-testid="composer-actions"]'), null);
			assert.ok(chip.parentElement!.parentElement!.querySelector('select[aria-label="Fach"]'));
			assert.equal(document.querySelector('[data-testid="practice-props-clear"]'), null);
		});
	}

	it("singular and plural node counts keep Clear in the same wrapping group", () => {
		for (const count of [1, 2]) {
			const document = documentFor(<NodePickerControl count={count} />);
			const chip = document.querySelector('[data-testid="practice-props-chip"]')!;
			const clear = document.querySelector('[data-testid="practice-props-clear"]')!;
			assert.equal(chip.textContent, `${count} Knoten ausgewählt`);
			assert.equal(chip.parentElement, clear.parentElement);
			assert.ok(!chip.parentElement!.classList.contains("flex-wrap"), "count and Clear never wrap apart");
		}
	});

	it("existing chat callers retain the standalone provider-key pill wrapper", () => {
		const document = documentFor(<ZeroKeysPill onOpen={() => {}} />);
		const wrapper = document.body.firstElementChild!;
		assert.equal(wrapper.tagName, "DIV");
		assert.ok(wrapper.classList.contains("justify-center"));
		assert.ok(wrapper.classList.contains("mb-2"));
	});

	it("the practice shell preserves a selected node in teaching mode", () => {
		const document = documentFor(<DraftShell busy={false} text="" onChange={() => {}} onSend={() => {}} mode="teach" picks={[{id:"n_1",name:"Parity",statement:"Odd + odd = even."}]} />);
		assert.equal(document.querySelector('[data-testid="practice-props-chip"]')!.textContent, "1 Knoten ausgewählt");
		assert.ok(document.querySelector('[data-testid="practice-props-clear"]'));
	});
});

describe("the reading-thinking field (owner round, 2026-10-07)", () => {
	it("carries vertical padding — the 1px-scrollbar absorption", () => {
		const html = renderToStaticMarkup(
			<ReadingThinkingField value="" revision={0} onChange={() => {}} claim={false} />,
		);
		// The fix (empirically diagnosed): Source Sans 3's font box (22px at
		// 16px) exceeds lh-input's 20px line box by 1px; Chromium counts that
		// in scrollHeight and a zero-padding field-sizing textarea becomes a
		// permanent 1px scroll (a bar shown empty AND at every expansion below
		// max-h). py-0.5 absorbs it — the composer/dock fields get the same
		// absorption implicitly from py-2. Line-height stays 1.25 (caret law).
		assert.ok(html.includes("py-0.5"), "the vertical padding is on the textarea");
		// The cap survives: growth past max-h-40 still scrolls honestly.
		assert.ok(html.includes("max-h-40"), "the 160px growth cap stays");
	});
});
