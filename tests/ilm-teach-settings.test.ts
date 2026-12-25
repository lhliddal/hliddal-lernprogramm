import { test } from "node:test";
import assert from "node:assert/strict";
import { phaseAt3 } from "../src/core/phases.ts";
import { derivePlanStatuses } from "../src/core/contracts/plan.ts";
import { composeProbeGuidance, composeTeachGuidance } from "../src/agent/ilm-teach-settings.ts";
import { composeIlmInstructions, composeIlmSourceInstructions } from "../src/agent/ilm/instructions.ts";

test("successful position marks teaching without a quiz", () => {
	const messages = [
		{ parts: [{ type: "tool-probe_done", state: "output-available", output: { ok: true } }] },
		{ parts: [{ type: "tool-plan_position", state: "output-available", input: { nodeId: "a" }, output: { ok: true } }] },
	];
	assert.equal(phaseAt3(messages), "teach");
	const tree = { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 };
	assert.equal(derivePlanStatuses(tree, [messages[1]!]).current, "a");
	assert.equal(phaseAt3([messages[0]!, { parts: [{ type: "tool-plan_position", state: "output-available", input: { nodeId: "a" }, output: { ok: false } }] }]), "plan");
});

test("native lesson scope includes original tasks and marked uncertainties", () => {
	for (const checks of ["adaptive", "off"] as const) {
		const guidance = composeTeachGuidance({ diagnosis: "active", checks });
		assert.match(guidance, /original tasks/);
		assert.match(guidance, /shared concepts/);
		assert.match(guidance, /marked uncertainties/);
		assert.doesNotMatch(guidance, /native probe|probe_done/);
		assert.match(guidance, checks === "off" ? /plan_position/ : /meaningful decision points/);
	}
});

test("diagnosis instructions are confined to the probe", () => {
	assert.match(composeProbeGuidance({ diagnosis: "active" }), /native probe/);
	assert.match(composeProbeGuidance({ diagnosis: "situational" }), /probe_done immediately/);
});

test("bounded entry, hint and correction remove the native completion tools", async () => {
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

test("ILM composition includes personal guidance and shared source rules", () => {
  const full = composeIlmInstructions();
  assert.ok(full.includes(composeIlmSourceInstructions()));
  for (const phrase of ["TWF", "symbolische Endformel", "ZSF-Referenzen", "selbst bearbeitbar"]) assert.ok(full.includes(phrase), phrase);
  assert.match(full, /Keine ungefragten.*Verständnischecks/);
});

test("source format follows the selected mode in ILM and native roles", () => {
  for (const [mode, marker] of [["detailed", "ausführliche Referenzen"], ["compact", "kompakte Referenzen"], ["on-request", "Nur auf ausdrückliche Nachfrage"]] as const) {
    const rules = composeIlmSourceInstructions(mode);
    assert.ok(composeIlmInstructions(mode).includes(rules));
    assert.ok(rules.includes(marker));
    assert.doesNotMatch(rules, /Mechanik|Thermodynamik|Elektrotechnik|{{referenceFormat}}/);
  }
});

test("only detailed source guidance accompanies the latest model input without changing history", async () => {
  const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
  const { createFauxCore } = await import("@earendil-works/pi-ai");
  const core = createFauxCore({});
  const engine = { model: core.getModel(), streamFn: core.streamSimple };
  const history = [
    { role: "user" as const, content: "Vorher", timestamp: 1 },
    { role: "user" as const, content: [{ type: "text" as const, text: "Jetzt" }], timestamp: 2 },
  ];
  const original = structuredClone(history);
  for (const referenceMode of ["detailed", "compact", "on-request"] as const) {
    const agent = createTeacherAgent(undefined, { engine, ilm: true, referenceMode });
    const wire = await agent.convertToLlm(history);
    assert.deepEqual(history, original);
    assert.deepEqual(wire[0], original[0]);
    if (referenceMode === "detailed") {
      const blocks = wire[1]?.content;
      assert.ok(Array.isArray(blocks) && blocks.length === 2);
      assert.deepEqual(blocks[0], { type: "text", text: "Jetzt" });
      const cue = blocks[1];
      assert.ok(cue?.type === "text" && cue.text.includes("erneuter Anwendung"));
      assert.ok(agent.state.systemPrompt.includes(cue.text.trim()));
    } else assert.deepEqual(wire[1], original[1]);
  }
});
