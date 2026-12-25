import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actionForBinding, eventBinding, KEYBOARD_ACTIONS, bindingForAction, formatBinding, IS_MAC, kbdEventForAction } from "../src/core/keyboard.ts";
import { kbdEventForAction as kbdEventForActionFromUi } from "../components/keyboard-shortcuts.tsx";

/**
 * Non-Latin keyboard layouts: with Ctrl/Cmd held, a Cyrillic (or Greek,
 * Hebrew, …) layout reports the LAYOUT's character in `key` — Ctrl+K on a
 * Russian layout is key "л" — so every letter shortcut went dead until the
 * learner switched back to a Latin layout. A modified letter whose `key` is
 * not ASCII falls back to its physical key (`code` KeyK → "k"). ASCII
 * character mappings (including AZERTY/Dvorak, where `key` is already
 * the intended letter) are untouched.
 */

function press(init: { key: string; code: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean }): KeyboardEvent {
	return { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init } as KeyboardEvent;
}

describe("eventBinding — non-Latin layouts", () => {
	it("Ctrl+K on a Russian layout is the model selector, as on a Latin layout", () => {
		const binding = eventBinding(press({ key: "л", code: "KeyK", ctrlKey: true }));
		assert.equal(binding, "mod+k");
		assert.equal(actionForBinding(binding), "open-model-picker");
	});

	it("shift stays explicit: Ctrl+Shift+F on a Russian layout is the sessions search", () => {
		const binding = eventBinding(press({ key: "А", code: "KeyF", ctrlKey: true, shiftKey: true }));
		assert.equal(binding, "mod+shift+f");
		assert.equal(actionForBinding(binding), "sessions-search");
	});

	it("Cmd+, on a Russian layout (key \"б\") opens settings", () => {
		const binding = eventBinding(press({ key: "б", code: "Comma", metaKey: true }));
		assert.equal(binding, "mod+,");
		assert.equal(actionForBinding(binding), "open-settings");
	});

	it("ASCII layout characters keep following `key`, not the physical position (AZERTY: the A key types q)", () => {
		assert.equal(eventBinding(press({ key: "q", code: "KeyA", ctrlKey: true })), "mod+q");
		assert.equal(eventBinding(press({ key: "k", code: "KeyK", ctrlKey: true })), "mod+k");
	});

	it("bare non-Latin typing is not a binding to rewrite", () => {
		assert.equal(eventBinding(press({ key: "л", code: "KeyK" })), "л");
		assert.equal(eventBinding(press({ key: "Л", code: "KeyK", shiftKey: true })), "л");
	});

	it("all current modified-letter defaults survive non-ASCII layout characters", () => {
		for (const action of KEYBOARD_ACTIONS) {
			const match = /^mod\+(shift\+)?([a-z])$/.exec(action.binding);
			if (!match) continue;
			for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
				const binding = eventBinding(press({ key: "λ", code: `Key${match[2]!.toUpperCase()}`, shiftKey: !!match[1], ...modifier }));
				assert.equal(binding, action.binding);
				assert.equal(actionForBinding(binding), action.id);
			}
		}
	});

	it("Alt/Option-only and combined modifiers use the same physical fallback", () => {
		assert.equal(eventBinding(press({ key: "˚", code: "KeyK", altKey: true })), "alt+k");
		assert.equal(eventBinding(press({ key: "б", code: "Comma", altKey: true })), "alt+,");
		assert.equal(eventBinding(press({ key: "Δ", code: "KeyD", ctrlKey: true, altKey: true, shiftKey: true })), "mod+alt+shift+d");
		assert.equal(eventBinding(press({ key: "q", code: "KeyA", altKey: true })), "alt+q", "ASCII still follows key, not position");
	});

	it("tests the reported character before Unicode lowercasing can expand it", () => {
		assert.equal(eventBinding(press({ key: "İ", code: "KeyI", ctrlKey: true, shiftKey: true })), "mod+shift+i");
		assert.equal(eventBinding(press({ key: "İ", code: "KeyI" })), "i\u0307", "bare typing keeps existing case normalization");
	});

	it("unmapped codes and named keys keep their existing key meanings", () => {
		assert.equal(eventBinding(press({ key: "é", code: "Digit2", ctrlKey: true })), "mod+é");
		assert.equal(eventBinding(press({ key: "ж", code: "Semicolon", ctrlKey: true })), "mod+ж");
		assert.equal(eventBinding(press({ key: "λ", code: "", ctrlKey: true })), "mod+λ");
		assert.equal(eventBinding(press({ key: "Dead", code: "KeyN", altKey: true })), "alt+dead");
		assert.equal(eventBinding(press({ key: "ArrowLeft", code: "ArrowLeft", ctrlKey: true })), "mod+arrowleft");
		assert.equal(eventBinding(press({ key: "?", code: "Slash", ctrlKey: true, shiftKey: true })), "mod+shift+?");
	});
});

/**
 * The ⌘B sidebar bug interlude (owner, 2026-09-25): ⌘B did nothing because
 * the sidebar listened on the pre-convention "lh:toggle-sidebar" while the
 * dispatcher sent "lh:kbd-toggle-sidebar". The fix is structural — both
 * sides compose the event name through the ONE helper — and these pins
 * hold the chain together: the registry maps the keypress to the action,
 * the helper spells the event, and the UI dispatcher imports the same
 * helper (not its own copy).
 */

describe("kbdEventForAction — the one spelling for action events", () => {
	it("dispatch and listen names are the helper's output", () => {
		assert.equal(kbdEventForAction("toggle-sidebar"), "lh:kbd-toggle-sidebar");
		assert.equal(kbdEventForAction("sessions-search"), "lh:kbd-sessions-search");
	});

	it("the dispatcher imports the same helper (no second spelling exists)", () => {
		assert.equal(kbdEventForActionFromUi, kbdEventForAction);
	});
});

describe("the ⌘B chain — keypress → binding → action → event", () => {
	it("mod+t is the toggle-user-thinking action (owner round, 2026-10-07)", () => {
		assert.equal(actionForBinding("mod+t"), "toggle-user-thinking");
		assert.equal(bindingForAction("toggle-user-thinking"), "mod+t");
		assert.equal(kbdEventForAction("toggle-user-thinking"), "lh:kbd-toggle-user-thinking");
	});

	it("mod+y is toggle-why; toggle-agent-thinking ships unbound", () => {
		assert.equal(actionForBinding("mod+y"), "toggle-why");
		assert.equal(bindingForAction("toggle-why"), "mod+y");
		assert.equal(kbdEventForAction("toggle-why"), "lh:kbd-toggle-why");
		assert.equal(bindingForAction("toggle-agent-thinking"), "");
		assert.equal(kbdEventForAction("toggle-agent-thinking"), "lh:kbd-toggle-agent-thinking");
		assert.equal(actionForBinding(""), undefined, "an empty binding never matches an event");
		const labels = Object.fromEntries(KEYBOARD_ACTIONS.map((a) => [a.id, [a.label, a.scope]]));
		assert.deepEqual(labels["toggle-why"], ["Alle Begründungen ein- oder ausblenden", "chat"]);
		assert.deepEqual(labels["toggle-agent-thinking"], ["Alle KI-Überlegungen ein- oder ausblenden", "chat"]);
	});

	it("mod+b is the toggle-sidebar action", () => {
		assert.equal(actionForBinding("mod+b"), "toggle-sidebar");
		assert.equal(bindingForAction("toggle-sidebar"), "mod+b");
		assert.equal(formatBinding("mod+b"), IS_MAC ? "⌘B" : "Ctrl+B");
	});

	it("the event the chain ends in is the one the sidebar answers on", () => {
		const action = actionForBinding("mod+b");
		assert.equal(action, "toggle-sidebar");
		assert.equal(kbdEventForAction(action), "lh:kbd-toggle-sidebar");
	});
});

describe("the thinking pill suffix — ⇧⇥ via the registry", () => {
	it("shift+tab uses the platform's modifier label and maps to cycle-thinking", () => {
		assert.equal(actionForBinding("shift+tab"), "cycle-thinking");
		assert.equal(formatBinding("shift+tab"), IS_MAC ? "⇧⇥" : "Shift+⇥");
	});
});

describe("the Alt session cycle is RETIRED (owner, 2026-10-10)", () => {
	// Barely used, felt laggy — session navigation lives IN the search
	// now (↑/↓ walk the filtered list, Enter opens; sidebar.tsx).
	it("⌥↑ / ⌥↓ / ⌥↵ bind to NOTHING — no stray action fires", () => {
		assert.equal(actionForBinding("alt+arrowup") ?? null, null);
		assert.equal(actionForBinding("alt+arrowdown") ?? null, null);
		assert.equal(actionForBinding("alt+enter") ?? null, null);
	});

	it("the actions are gone from the table (cheat sheet + settings render the registry)", () => {
		const ids = KEYBOARD_ACTIONS.map((a) => a.id as string);
		assert.ok(!ids.includes("cycle-session-prev"));
		assert.ok(!ids.includes("cycle-session-next"));
		assert.ok(!ids.includes("open-session"));
	});
});

describe("formatBinding preserves the '+' key", () => {
	it("formats bare '+' and modifier combinations ending in '+'", () => {
		assert.equal(formatBinding(""), "");
		assert.equal(formatBinding("+"), "+");
		assert.equal(formatBinding("mod++"), IS_MAC ? "⌘+" : "Ctrl++");
		assert.equal(formatBinding("alt++"), IS_MAC ? "⌥+" : "Alt++");
		assert.equal(formatBinding("mod+shift++"), IS_MAC ? "⌘⇧+" : "Ctrl+Shift++");
	});
});
