import React from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { Quote } from "lucide-react";
import { SelectionToolbarButtons, resolveSelectionButtons } from "../components/selection-toolbar.tsx";
import { nativeSelectionAction, type SelectionAction } from "../components/selection-action-registry.ts";
import type { CapturedSelection } from "../components/selection-text.ts";
import { isSelectionRectVisible, resolveSelectionActionPosition } from "../components/selection-actions.ts";

(globalThis as Record<string, unknown>).React = React;

const capture = { viewport: {} as Element, messageId: "m", range: {} as Range, selector: { text: "x", start: 0, end: 1, prefix: "", suffix: "" } } satisfies CapturedSelection;
const action = (over: Partial<Parameters<typeof nativeSelectionAction>[0]> = {}) => nativeSelectionAction({
	id: "a", name: "A", ariaLabel: "Do A", icon: Quote, visible: () => true, onSelect: () => true, ...over,
});
const documentFor = (actions: SelectionAction[]) => parseHTML(`<html><body>${renderToStaticMarkup(<SelectionToolbarButtons buttons={resolveSelectionButtons(actions, capture)} onInvoke={() => {}} />)}</body></html>`).document;

describe("SelectionToolbarButtons", () => {
	it("shows one button per visible action and resolves each predicate once", () => {
		let checks = 0;
		const document = documentFor([action({ disabledLabel: () => { checks++; return null; } }), action({ id: "b", name: "B", visible: () => false })]);
		assert.deepEqual([...document.querySelectorAll("button")].map((b) => b.textContent), ["A"]);
		assert.equal(checks, 1);
	});

	it("renders a disabled action with its replacement label and accessible name", () => {
		const document = documentFor([action({ disabledLabel: () => "Shorten selection" })]);
		const button = document.querySelector("button")!;
		assert.equal(button.textContent, "Shorten selection");
		assert.equal(button.getAttribute("aria-label"), "Shorten selection");
		assert.ok(button.hasAttribute("disabled"));
	});

	it("renders trusted plugin SVG and busy state, with a fallback icon and name", () => {
		const document = documentFor([
			{ ...action(), key: "plugin/a/read/1", name: "Read aloud", ariaLabel: undefined, icon: '<svg data-read-icon="true" />', availability: () => ({ disabledLabel: null, busy: true }) },
			{ ...action(), key: "plugin/b/read/2", icon: undefined },
		]);
		const [busy, fallback] = [...document.querySelectorAll("button")];
		assert.equal(busy!.getAttribute("aria-label"), "Read aloud");
		assert.equal(busy!.getAttribute("aria-busy"), "true");
		assert.ok(busy!.hasAttribute("disabled") && busy!.querySelector("[data-read-icon]"));
		assert.ok(fallback!.querySelector("svg.lucide-puzzle"));
	});

	it("is opaque in dark mode too (the outline variant's dark fill is translucent)", () => {
		const document = documentFor([action()]);
		const classes = document.querySelector("button")!.getAttribute("class")!.split(/\s+/);
		assert.ok(classes.includes("dark:bg-popover"), classes.join(" "));
		assert.ok(!classes.includes("dark:bg-input/30"));
		assert.ok(!classes.includes("dark:hover:bg-input/50"));
	});
});

describe("native selection adapter", () => {
	it("reports done only when handled, and rechecks availability on admission", () => {
		assert.equal(action().invoke(capture), true);
		assert.equal(action({ onSelect: () => false }).invoke(capture), false);
		assert.equal(action({ disabledLabel: () => "no", onSelect: () => assert.fail("disabled") }).invoke(capture), false);
		assert.equal(action({ visible: () => false, onSelect: () => assert.fail("hidden") }).invoke(capture), false);
	});
});

const bounds = { left: 100, top: 50, right: 700, bottom: 650 };
const viewport = { width: 1000, height: 800 };

describe("resolveSelectionActionPosition", () => {
	it("prefers the pointer", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: { left: 200, top: 100, right: 300, bottom: 120 }, pointer: { x: 250, y: 110 }, viewport }), { x: 250, y: 110 });
	});
	it("falls back to the right end of the last line, 4px below", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: { left: 200, top: 100, right: 300, bottom: 120 }, pointer: null, viewport }), { x: 300, y: 124 });
	});
	it("falls back to the top right of the bounds without a rect", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: null, pointer: null, viewport }), { x: 560, y: 62 });
	});
	it("clamps 8px inside the bounds and the window", () => {
		assert.deepEqual(resolveSelectionActionPosition({ bounds, selectionRect: null, pointer: { x: 5, y: 900 }, viewport }), { x: 108, y: 642 });
	});
});

describe("isSelectionRectVisible", () => {
	it("needs a positive-area intersection with every clip", () => {
		const rect = { left: 10, top: 10, right: 50, bottom: 20 };
		assert.equal(isSelectionRectVisible(rect, [{ left: 0, top: 0, right: 100, bottom: 100 }]), true);
		assert.equal(isSelectionRectVisible(rect, [{ left: 50, top: 0, right: 100, bottom: 100 }]), false);
		assert.equal(isSelectionRectVisible(rect, [{ left: 0, top: 0, right: 100, bottom: 100 }, { left: 0, top: 20, right: 100, bottom: 30 }]), false);
	});
});
