import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ilm-didactics-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth", "auth.json");
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("T03/T16: explicit help requests preserve the active attempt", async () => {
  const { helpIntent } = await import("../src/core/ilm-routing.ts");
  const { composePracticeHelpGuidance } = await import("../src/agent/ilm-teach-settings.ts");
  for (const text of ["TWF", "Bitte nicht lösen, nur ein Tipp.", "Gib mir einen Hinweis"]) assert.equal(helpIntent(text), "hint");
  for (const text of ["Löse vollständig", "Wie löse ich das ohne Taschenrechner?", "Mein Ergebnis ist 6 N"]) assert.notEqual(helpIntent(text), "hint");
  assert.match(composePracticeHelpGuidance(), /Do not call conclude/);
});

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

test("T12: explanation-only teacher exposes a working plan position tool", async () => {
  const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
  const { chatStore } = await import("../src/store/chats.ts");
  const { jobStore } = await import("../src/store/jobs.ts");
  const { createFauxCore } = await import("@earendil-works/pi-ai");
  const chat = chatStore.createChat("synthetic");
  chatStore.saveTree(chat.id, { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 });
  const faux = createFauxCore({});
  const agent = createTeacherAgent({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }, {
    engine: { model: faux.getModel(), streamFn: faux.streamSimple },
    teachGuidance: { diagnosis: "situational", checks: "off" },
  });
  const tool = agent.state.tools.find(t => t.name === "plan_position");
  assert.ok(tool, "plan_position is required by the explanation-only prompt");
  for (const nodeId of ["a", "b", "missing"]) {
    const result = await tool.execute("position", { nodeId }, new AbortController().signal);
    assert.equal((result.details as { ok: boolean }).ok, nodeId !== "missing");
  }
});
