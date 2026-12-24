import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import { parseHTML } from "linkedom";
import { ComposerSetup, NodePickerControl } from "../components/composer-actions.tsx";
import { ZeroKeysPill } from "../components/setup-cta.tsx";
import { HybridControls, HYBRID_DEFAULTS } from "../components/hybrid-controls.tsx";
import { DraftShell } from "../components/new-session.tsx";

const modelSetup = <button data-testid="setup-cta">Modelle einrichten</button>;
const keySetup = <ZeroKeysPill inline onOpen={() => {}} />;
function documentFor(node: React.ReactNode) {
	return parseHTML(`<html><body>${renderToStaticMarkup(node)}</body></html>`).document;
}

describe("composer action row", () => {
	it("renders nothing when setup is complete", () => {
		assert.equal(renderToStaticMarkup(<ComposerSetup setup={false} />), "");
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
