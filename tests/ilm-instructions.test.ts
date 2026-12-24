import { test } from "node:test";
import assert from "node:assert/strict";
import { composeIlmInstructions, composeIlmSourceInstructions } from "../src/agent/ilm/instructions.ts";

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
