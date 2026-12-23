import test from "node:test";
import assert from "node:assert/strict";
import { composeProbeGuidance, composeTeachGuidance } from "../src/agent/ilm-teach-settings.ts";

test("D: native lesson scope includes original tasks and marked uncertainties", () => {
	for (const checks of ["adaptive", "off"] as const) {
		const guidance = composeTeachGuidance({ diagnosis: "active", checks });
		assert.match(guidance, /original tasks/);
		assert.match(guidance, /shared concepts/);
		assert.match(guidance, /marked uncertainties/);
		assert.doesNotMatch(guidance, /native probe|probe_done/);
		assert.match(guidance, checks === "off" ? /plan_position/ : /meaningful decision points/);
	}
});

test("D: diagnosis instructions are confined to the probe", () => {
	assert.match(composeProbeGuidance({ diagnosis: "active" }), /native probe/);
	assert.match(composeProbeGuidance({ diagnosis: "situational" }), /probe_done immediately/);
});

test("A/B: bounded entry, hint and correction remove the native completion tools", async () => {
	const { createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
	const { createFauxCore } = await import("@earendil-works/pi-ai");
	const core = createFauxCore({});
	const agent = createPracticeAgent({ chatId: "synthetic", chatStore: { getChat: () => null } }, {
		engine: { model: core.getModel(), streamFn: core.streamSimple }, practiceHelp: true, personalSources: true,
	});
	assert.ok(!agent.state.tools.some(tool => tool.name === "problem" || tool.name === "conclude"));
	assert.match(agent.state.systemPrompt, /explicit course language/);
	assert.match(agent.state.systemPrompt, /Korrekter Zwischenschritt/);
	assert.match(agent.state.systemPrompt, /Korrekte Endformel/);
	assert.doesNotMatch(agent.state.systemPrompt, /Standing prohibitions|Only one problem may be active/);
});
