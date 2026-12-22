import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ilm-round2-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth", "auth.json");
process.env.OPENROUTER_API_KEY = "test-key";
after(() => fs.rmSync(root, { recursive: true, force: true }));

async function fixture() {
  const { chatStore } = await import("../src/store/chats.ts");
  const { handleChatInput } = await import("../src/server/chat-handler.ts");
  const { createTeacherAgent, createPracticeAgent } = await import("../src/agent/teacher-agent.ts");
  const { createTeacherTools } = await import("../src/agent/tools.ts");
  const { jobStore } = await import("../src/store/jobs.ts");
  const { isTurnRunning } = await import("../src/server/turn-liveness.ts");
  const chat = chatStore.createChat("synthetic", undefined, { selection: "auto", diagnosis: "active", checks: "adaptive" });
  chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
  chatStore.saveTree(chat.id, { nodes: [{ id: "force", title: "Force" }], edges: [], version: 1 });
  async function turn(input: import("../src/core/input-events.ts").ChatInput, response: ReturnType<typeof fauxAssistantMessage> = fauxAssistantMessage([fauxText("Synthetic reply")])) {
    const core = createFauxCore({});
    core.setResponses([response]);
    const res = await handleChatInput(chat.id, input, opts => {
      const options = { engine: { model: core.getModel(), streamFn: core.streamSimple }, messages: opts.messages };
      return input.type === "next" || input.type === "thinking" || response.content.some(c => c.type === "toolCall" && (c.name === "problem" || c.name === "conclude"))
        ? createPracticeAgent({ chatId: chat.id, chatStore }, options)
        : createTeacherAgent(undefined, { ...options, tools: createTeacherTools({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }) });
    });
    const body = await res.text();
    for (let i = 0; isTurnRunning(chat.id) && i < 100; i++) await new Promise(r => setTimeout(r, 20));
    return { status: res.status, body };
  }
  return { chat, chatStore, turn };
}

test("T14/T17: weiter restores the pending teach question", async () => {
  const { chat, chatStore, turn } = await fixture();
  await turn({ type: "text", text: "Bring mir Kräfte bei" }, fauxAssistantMessage([
    fauxToolCall("quiz", { question: "Welche Einheit?", options: [{ label: "Newton" }, { label: "Joule" }], correctAnswer: "Newton", explanation: "Krafteinheit.", type: "check", nodeId: "force" }, { id: "quiz-1" }),
  ], { stopReason: "toolUse" }));
  const { danglingQuestionOf } = await import("../src/core/native-messages.ts");
  assert.equal(danglingQuestionOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "quiz-1", JSON.stringify(chatStore.getChat(chat.id)!.messages));
  assert.equal((await turn({ type: "text", text: "Bring mir stattdessen Thermodynamik bei" })).status, 409);
  assert.equal((await turn({ type: "text", text: "Bitte beginne eine Lektion zu Thermodynamik" })).status, 409);
  assert.equal((await turn({ type: "text", text: "Thermodynamik" })).status, 409);
  assert.equal(danglingQuestionOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "quiz-1");
  assert.equal((await turn({ type: "text", text: "Und die Einheit?", learningInterruption: true })).status, 200);
  assert.equal(chatStore.getChat(chat.id)!.hybrid?.active, "ilm");
  await turn({ type: "text", text: "Warum gilt das?" });
  await turn({ type: "text", text: "weiter" });
  const saved = chatStore.getChat(chat.id)!;
  const { projectFlowMessages } = await import("../src/core/ilm-routing.ts");
  assert.equal(saved.hybrid?.active, "teach");
  assert.equal(danglingQuestionOf(projectFlowMessages(saved.messages, saved.hybrid?.ownership ?? {}, "teach", "teach"))?.toolCallId, "quiz-1");
  const { buildAnswer, normalizeOptions, resolveCorrect } = await import("../src/core/question-core.ts");
  const options = normalizeOptions([{ label: "Newton" }, { label: "Joule" }]);
  const answer = buildAnswer({ id: "quiz-1", kind: "quiz", question: "Welche Einheit?", mode: "single-select", options,
    correctIndices: resolveCorrect("Newton", options).indices, explanation: "Krafteinheit.", createdAt: new Date().toISOString() }, { values: ["Newton"] });
  assert.equal((await turn({ type: "answer", toolCallId: "quiz-1", answer })).status, 200);
  assert.equal((await turn({ type: "answer", toolCallId: "quiz-1", answer })).status, 400);
});

test("T16: negated and quoted solution requests do not conclude practice", async () => {
  const { chat, chatStore, turn } = await fixture();
  await turn({ type: "text", text: "Gib mir eine Aufgabe" }, fauxAssistantMessage([
    fauxToolCall("problem", { statement: "Berechne die Kraft.", mode: "recall", modelSolution: "SECRET 6 N" }, { id: "p1" }),
  ], { stopReason: "toolUse" }));
  await turn({ type: "thinking", problemCallId: "p1", text: "Bitte nicht lösen, nur ein Tipp." });
  const { activeProblemOf } = await import("../src/core/native-messages.ts");
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "p1");
  await turn({ type: "text", text: "Bitte nicht lösen, nur ein Tipp." });
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "p1");
});

test("T15/T16/T18: reveal concludes once and Next works in a formerly normal chat", async () => {
  const { chat, chatStore, turn } = await fixture();
  const pose = (id: string) => fauxAssistantMessage([
    fauxToolCall("problem", { statement: "Berechne die Kraft.", mode: "recall", modelSolution: "SECRET 6 N" }, { id }),
  ], { stopReason: "toolUse" });
  assert.equal((await turn({ type: "text", text: "Gib mir eine Aufgabe" }, pose("p1"))).status, 200);
  assert.equal((await turn({ type: "next" })).status, 400);
  assert.equal((await turn({ type: "text", text: "Wie löse ich das ohne Taschenrechner?" })).status, 200);
  const { activeProblemOf } = await import("../src/core/native-messages.ts");
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "p1");
  assert.equal((await turn({ type: "text", text: "Löse vollständig" })).status, 200);
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages), null);
  const saved = chatStore.getChat(chat.id)!;
  assert.equal(saved.hybrid?.active, "ilm");
  assert.equal(saved.messages.filter(m => m.role === "toolResult" && m.toolName === "conclude").length, 1);
  assert.equal((await turn({ type: "next" }, pose("p2"))).status, 200);
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "p2");
  assert.equal((await turn({ type: "next" })).status, 400);
});

test("T16: an explicit full solution in the practice editor reveals only the targeted attempt", async () => {
  const { chat, chatStore, turn } = await fixture();
  const pose = fauxAssistantMessage([fauxToolCall("problem", {
    statement: "Berechne die Kraft.", mode: "recall", modelSolution: "SECRET 6 N",
  }, { id: "dock-p1" })], { stopReason: "toolUse" });
  await turn({ type: "text", text: "Gib mir eine Aufgabe" }, pose);
  assert.equal((await turn({ type: "thinking", problemCallId: "old", text: "Löse vollständig" })).status, 400);
  assert.equal((await turn({ type: "thinking", problemCallId: "dock-p1", text: "Löse vollständig" })).status, 200);
  const saved = chatStore.getChat(chat.id)!;
  const { activeProblemOf } = await import("../src/core/native-messages.ts");
  assert.equal(activeProblemOf(saved.messages), null);
  assert.equal(saved.messages.filter(m => m.role === "toolResult" && m.toolName === "conclude").length, 1);
});

test("E: competing group and open card require an explicit continuation", async () => {
  const { chat, chatStore, turn } = await fixture();
  await turn({ type: "text", text: "Bring mir Kräfte bei" }, fauxAssistantMessage([
    fauxToolCall("quiz", { question: "Welche Einheit?", options: [{ label: "Newton" }, { label: "Joule" }], correctAnswer: "Newton", explanation: "Krafteinheit.", type: "check", nodeId: "force" }, { id: "card" }),
  ], { stopReason: "toolUse" }));
  await turn({ type: "text", text: "Löse die Serie in Gruppen, zuerst A." });
  assert.equal(chatStore.getChat(chat.id)?.hybrid?.active, "ilm");
  assert.equal((await turn({ type: "text", text: "weiter" })).status, 409);
  assert.equal((await turn({ type: "text", text: "nächste Gruppe" })).status, 200);
  assert.equal((await turn({ type: "text", text: "Lernkarte fortsetzen" })).status, 200);
  assert.equal(chatStore.getChat(chat.id)?.hybrid?.active, "teach");
  const { danglingQuestionOf } = await import("../src/core/native-messages.ts");
  const { projectFlowMessages } = await import("../src/core/ilm-routing.ts");
  const saved = chatStore.getChat(chat.id)!;
  assert.equal(danglingQuestionOf(projectFlowMessages(saved.messages, saved.hybrid?.ownership ?? {}, "teach", "teach"))?.toolCallId, "card");
});
