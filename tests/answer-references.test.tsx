import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { composeIlmSourceInstructions } from "../src/agent/ilm/instructions.ts";
import { AnswerText, splitReferences } from "../components/answer-text.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { LearningSection } from "../components/settings/learning-section.tsx";
import { resolveSettings, resolveTheme, sanitizeUserSettings } from "../src/core/index.ts";
import { parseAgentSettingsBody, parseAppearanceSettingsBody } from "../src/server/settings-body.ts";

(globalThis as Record<string, unknown>).React = React;
const refs = "**R1** Skript S. 2 · Energie";
const answer = "Daraus folgt die Lösung.";
const text = "**ZSF-Referenzen**\n\n" + refs + "\n\n---\n\n" + answer;

test("reference blocks fold independently of the explanation, including older replies", () => {
	for (const header of ["**ZSF-Referenzen**", "### ZSF-Referenzen · Grundlage der Lösung"]) {
		assert.deepEqual(splitReferences(text.replace("**ZSF-Referenzen**", header)), { references: refs, answer });
	}
	assert.deepEqual(splitReferences("**ZSF-Referenzen**\nR1", true), { references: "R1", answer: "" });
	for (const prefix of ["", "Bisherige Lösung\n", "```md\n"]) {
		assert.equal(splitReferences(prefix + text.split("---")[0]), undefined);
		if (prefix) assert.equal(splitReferences(prefix + text), undefined);
	}
	for (const collapseReferences of [true, false]) {
		const { document } = parseHTML(renderToStaticMarkup(
			<AppearanceProvider initialTheme={resolveTheme(undefined)} initialAppearance={{ collapseReferences }}>
				<AnswerText text={text} streaming={false} />
			</AppearanceProvider>,
		));
		const details = document.querySelector("details")!;
		assert.equal(details.hasAttribute("open"), !collapseReferences);
		assert.match(details.textContent!, /Energie/);
		assert.equal(details.nextElementSibling?.textContent, answer);
	}
});

test("settings accept only valid preferences and show resolved defaults", () => {
	assert.equal(parseAgentSettingsBody({ referenceMode: "verbose" }).ok, false);
	assert.equal(parseAppearanceSettingsBody({ collapseReferences: "false" }).ok, false);
	const record = sanitizeUserSettings({ version: 1, agent: { referenceMode: "compact" }, appearance: { collapseReferences: false } });
	assert.equal(resolveSettings(record).agent.referenceMode, "compact");
	assert.equal(resolveSettings(record).appearance.collapseReferences, false);
	const { document } = parseHTML(renderToStaticMarkup(<LearningSection record={{ version: 1 }} write={async () => true} />));
	assert.equal(document.querySelector("input[type=radio][checked]")?.getAttribute("value"), "detailed");
	assert.equal(document.querySelector('[role=switch]')?.getAttribute("aria-checked"), "true");
});

test("manual reference folding carries through the next streamed reply and stays scoped to the chat", async t => {
	const { document, window } = parseHTML("<html><body><main></main></body></html>");
	const saved = new Map<string, string>();
	for (const [key, value] of Object.entries({
		window, document, IS_REACT_ACT_ENVIRONMENT: true,
		sessionStorage: {
			getItem: (key: string) => saved.get(key) ?? null,
			setItem: (key: string, value: string) => saved.set(key, value),
		},
	})) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, key);
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		t.after(() => {
			if (previous) Object.defineProperty(globalThis, key, previous);
			else Reflect.deleteProperty(globalThis, key);
		});
	}
	t.mock.method(globalThis, "fetch", async () => Response.json({ themes: [] }));
	const root = createRoot(document.querySelector("main")!);
	const openStates = () => [...document.querySelectorAll("details")].map(block => block.hasAttribute("open"));
	const toggle = (index: number) => act(async () => {
		const summary = document.querySelectorAll("summary")[index];
		assert.ok(summary, `Missing reference summary at index ${index}`);
		summary.click();
	});
	const render = (second?: string, streaming = false, first = true) => act(async () => root.render(
		<AppearanceProvider initialTheme={resolveTheme(undefined)} initialAppearance={{ collapseReferences: false }}>
			{first && <AnswerText key="first" chatId="analysis" text={text} streaming={false} />}
			{second && <AnswerText key="next" chatId="analysis" text={second} streaming={streaming} />}
			<AnswerText key="other" chatId="other" text={text} streaming={false} />
		</AppearanceProvider>,
	));
	try {
		await render();
		await toggle(0);
		assert.deepEqual(openStates(), [false, true]);
		await render("**ZSF-Referenzen**\nR1", true);
		assert.deepEqual(openStates(), [false, false, true]);
		await render(text);
		assert.deepEqual(openStates(), [false, false, true]);
		await toggle(1);
		assert.deepEqual(openStates(), [false, true, true]);
		await render(undefined, false, false);
		await render();
		assert.deepEqual(openStates(), [true, true]);
	} finally {
		await act(async () => root.unmount());
	}
});

test("the detailed example keeps two entries together and repeated local formulas visible when folded", () => {
	const rules = composeIlmSourceInstructions("detailed");
	const example = rules.slice(rules.indexOf("**ZSF-Referenzen**\n"));
	for (const streaming of [true, false]) {
		const { document } = parseHTML(renderToStaticMarkup(
			<AppearanceProvider initialTheme={resolveTheme(undefined)} initialAppearance={{ collapseReferences: true }}>
				<AnswerText text={example} streaming={streaming} />
			</AppearanceProvider>,
		));
		assert.equal(document.querySelector("details")?.hasAttribute("open"), false);
		assert.equal(document.querySelectorAll(".lh-references > h3").length, 1);
		assert.deepEqual([...document.querySelectorAll(".lh-references > h4")].map(h => h.textContent?.slice(0, 2)), ["R1", "R2"]);
		assert.equal(document.querySelectorAll(".lh-references .katex-display").length, 2);
		const explanation = document.querySelector("details + .lh-prose")!;
		assert.deepEqual([...explanation.querySelectorAll("strong")].map(s => s.textContent), ["R2", "R2", "R1", "R2", "R1"]);
		assert.deepEqual([...explanation.querySelectorAll("strong + span .katex")].map(s => s.getAttribute("data-tex")), ["E_p=mgh", "E_k=\\frac12 mv^2", "E_p=mgh", "E_k=\\frac12 mv^2"]);
		assert.ok(explanation.querySelector(".katex-display"));
	}
});
