import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ilm-didactics-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth", "auth.json");
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("T11: situational probe can conclude without posing a question", async () => {
  const { createProberAgent } = await import("../src/agent/teacher-agent.ts");
  const { chatStore } = await import("../src/store/chats.ts");
  const { jobStore } = await import("../src/store/jobs.ts");
  const { createFauxCore } = await import("@earendil-works/pi-ai");
  const chat = chatStore.createChat("synthetic");
  const faux = createFauxCore({});
  let delivered = 0;
  const agent = createProberAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {}, deliver: () => { delivered++; } }, {
    engine: { model: faux.getModel(), streamFn: faux.streamSimple },
    teachGuidance: { diagnosis: "situational", checks: "off" },
  });
  assert.match(agent.state.systemPrompt, /call probe_done immediately/);
  const done = agent.state.tools.find(t => t.name === "probe_done");
  assert.ok(done);
  const result = await done.execute("probe", { assessment: { strands: [{ strand: "Force", assessment: "Unknown from the available context." }] } }, new AbortController().signal);
  assert.equal((result.details as { ok: boolean }).ok, true);
  assert.equal(delivered, 1);
});

for (const checks of ["adaptive", "off"] as const) test(`T12: ${checks} teacher can move the plan without a quiz`, async () => {
  const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
  const { chatStore } = await import("../src/store/chats.ts");
  const { jobStore } = await import("../src/store/jobs.ts");
  const { createFauxCore } = await import("@earendil-works/pi-ai");
  const chat = chatStore.createChat("synthetic");
  chatStore.saveTree(chat.id, { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 });
  const faux = createFauxCore({});
  const agent = createTeacherAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, {
    engine: { model: faux.getModel(), streamFn: faux.streamSimple },
    teachGuidance: { diagnosis: "situational", checks },
  });
  assert.doesNotMatch(agent.state.systemPrompt, /every step, with .quiz.|One step, one check/);
  const tool = agent.state.tools.find(t => t.name === "plan_position");
  assert.ok(tool, "plan_position is required by the explanation-only prompt");
  for (const nodeId of ["a", "b", "missing"]) {
    const result = await tool.execute("position", { nodeId }, new AbortController().signal);
    assert.equal((result.details as { ok: boolean }).ok, nodeId !== "missing");
  }
});
