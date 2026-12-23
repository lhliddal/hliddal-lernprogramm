import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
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
	assert.equal(document.querySelector("option[selected]")?.getAttribute("value"), "detailed");
	assert.equal(document.querySelector('[role=switch]')?.getAttribute("aria-checked"), "true");
});

test("the detailed ILM example renders as a document, entry and display equation", () => {
	const rules = composeIlmSourceInstructions("detailed");
	const example = rules.slice(rules.indexOf("**ZSF-Referenzen**"), rules.indexOf("Je Dokument"));
	for (const streaming of [true, false]) {
		const { document } = parseHTML(renderToStaticMarkup(<AnswerText text={example} streaming={streaming} />));
		assert.equal(document.querySelector(".lh-references > h3")?.textContent, "Dokumentname");
		assert.match(document.querySelector(".lh-references > h4")?.textContent ?? "", /^R1 — 2.1/);
		assert.equal(document.querySelector(".lh-references h4 em")?.textContent, "PDF-S. 4");
		assert.ok(document.querySelector(".lh-references .katex-display"));
		assert.ok(document.querySelector("details + .lh-prose .katex"));
	}
});
