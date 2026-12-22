import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { composeProbeGuidance, composeTeachGuidance, composePracticeHelpGuidance } from "../src/agent/ilm-teach-settings.ts";

test("D: native lesson scope includes original tasks without a node per task", () => {
	for (const checks of ["adaptive", "off"] as const) {
		const guidance = composeTeachGuidance({ diagnosis: "active", checks });
		assert.match(guidance, /original tasks/);
		assert.match(guidance, /shared concepts/);
		assert.match(guidance, /native method/);
		assert.doesNotMatch(guidance, /native probe|probe_done/);
		assert.match(guidance, checks === "off" ? /plan_position/ : /meaningful decision points/);
	}
});

test("D: diagnosis instructions are confined to the probe", () => {
	assert.match(composeProbeGuidance({ diagnosis: "active" }), /native probe/);
	assert.match(composeProbeGuidance({ diagnosis: "situational" }), /probe_done immediately/);
});

test("A: practice hint guidance preserves the native attempt without duplicate base rules", () => {
	assert.match(composePracticeHelpGuidance(), /Do not call conclude/);
	const base = readFileSync(new URL("../src/agent/prompts/practice/00-base.md", import.meta.url), "utf8");
	assert.doesNotMatch(base, /explicit TWF or hint-only request/);
	assert.match(base, /Only one problem may be active/);
});

test("A/B: bounded entry, hint and correction remove the native completion tools", async () => {
	const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
	const { createFauxCore } = await import("@earendil-works/pi-ai");
	const core = createFauxCore({});
	for (const practiceHelp of ["entry", "hint", "correct"] as const) {
		const agent = createPracticeAgent({ chatId: "synthetic", chatStore: { getChat: () => null } }, {
			engine: { model: core.getModel(), streamFn: core.streamSimple }, practiceHelp, personalSources: true,
		});
		assert.ok(!agent.state.tools.some(tool => tool.name === "problem" || tool.name === "conclude"));
		assert.match(agent.state.systemPrompt, /explicit course language/);
		assert.match(agent.state.systemPrompt, practiceHelp === "entry" ? /first useful step/ :
			practiceHelp === "hint" ? /Do not call conclude/ : /full assessment/);
	}
});
