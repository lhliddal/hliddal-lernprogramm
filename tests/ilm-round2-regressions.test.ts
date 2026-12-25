import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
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
  const builds: import("../src/agent/teacher-agent.ts").AgentBuildOptions[] = [];
  chatStore.saveSettings(chat.id, { model: { provider: "openrouter", id: "z-ai/glm-5.3-flash" } });
  chatStore.saveTree(chat.id, { nodes: [{ id: "force", title: "Force" }], edges: [], version: 1 });
  async function turn(input: import("../src/core/input-events.ts").ChatInput, response: ReturnType<typeof fauxAssistantMessage> = fauxAssistantMessage([fauxText("Synthetic reply")])) {
    const core = createFauxCore({});
    core.setResponses([response]);
    const res = await handleChatInput(chat.id, input, opts => {
      builds.push(opts);
      const options = { engine: { model: core.getModel(), streamFn: core.streamSimple }, messages: opts.messages };
      return input.type === "next" || input.type === "thinking" || response.content.some(c => c.type === "toolCall" && (c.name === "problem" || c.name === "conclude"))
        ? createPracticeAgent({ chatId: chat.id, chatStore }, options)
        : createTeacherAgent(undefined, { ...options, tools: createTeacherTools({ chatId: chat.id, chatStore, jobStore, spawn: () => {} }) });
    });
    const body = await res.text();
    for (let i = 0; isTurnRunning(chat.id) && i < 100; i++) await new Promise(r => setTimeout(r, 20));
    return { status: res.status, body };
  }
  return { chat, chatStore, turn, builds };
}

test("manual modes ignore ordinary routing suggestions, Auto still follows them", async () => {
  const { chat, chatStore, turn } = await fixture();
  for (const [selection, text, expected] of [
    ["teach", "Warum gilt das?", "teach"],
    ["practice", "Erkläre mir die Kraft", "practice"],
    ["ilm", "Bring mir Kräfte bei", "ilm"],
    ["auto", "Bring mir Kräfte bei", "teach"],
    ["auto", "Gib mir eine Aufgabe", "practice"],
    ["auto", "Warum gilt das?", "ilm"],
  ] as const) {
    chatStore.saveHybrid(chat.id, { ...chatStore.getChat(chat.id)!.hybrid!, selection });
    assert.equal((await turn({ type:"text", text })).status, 200);
    const saved = chatStore.getChat(chat.id)!;
    assert.equal(saved.hybrid?.selection, selection);
    assert.equal(saved.hybrid?.active, expected);
    assert.equal(saved.hybrid?.ownership?.[saved.messages.at(-1)!.id]?.owner, expected);
  }
});

test("an explicit TWF request is scoped to the turn and cannot reactivate a paused task in manual ILM", async () => {
  const { chat, chatStore, turn, builds } = await fixture();
  const select = (selection: "teach" | "ilm") =>
    chatStore.saveHybrid(chat.id, { ...chatStore.getChat(chat.id)!.hybrid!, active:selection, selection });
  select("teach");
  await turn({type:"text",text:"TWF: Wie fange ich an?"});
  assert.equal(chatStore.getChat(chat.id)!.hybrid?.active, "ilm");
  assert.equal(chatStore.getChat(chat.id)!.hybrid?.selection, "teach");
  await turn({type:"text",text:"Warum ist das so?"});
  assert.equal(chatStore.getChat(chat.id)!.hybrid?.active, "teach");
  chatStore.saveHybrid(chat.id, { ...chatStore.getChat(chat.id)!.hybrid!, selection:"auto" });
  await turn({type:"text",text:"Gib mir eine Aufgabe"}, fauxAssistantMessage([
    fauxToolCall("problem", {statement:"Berechne die Kraft",mode:"recall",modelSolution:"PRIVATE_FORCE"}, {id:"paused"}),
  ],{stopReason:"toolUse"}));
  select("ilm");
  assert.equal((await turn({type:"text",text:"TWF: Nur ein Tipp zu meiner anderen Aufgabe"})).status, 200);
  assert.equal(chatStore.getChat(chat.id)!.hybrid?.active, "ilm");
  assert.doesNotMatch(JSON.stringify(builds.at(-1)?.messages), /PRIVATE_FORCE/);
  assert.equal((await turn({type:"thinking",problemCallId:"paused",text:"Test"})).status, 400);
  const count = builds.length;
  assert.equal((await turn({type:"text",text:"Lernkarte fortsetzen"})).status, 200);
  assert.equal(builds.length, count);
  assert.equal(chatStore.getChat(chat.id)!.hybrid?.active, "practice");
  assert.equal(chatStore.getChat(chat.id)!.hybrid?.selection, "ilm");
  await turn({type:"thinking",problemCallId:"paused",text:"TWF"}, fauxAssistantMessage("", { stopReason: "error", errorMessage: "Offline" }));
  assert.equal(builds.at(-1)?.practiceHelp, true);
  assert.equal((await turn({type:"retry"})).status, 200);
  assert.equal(builds.at(-1)?.practiceHelp, true);
});

test("a help limit in ILM covers its own request, a failed attempt and the retry", async () => {
  const { chat, chatStore, turn, builds } = await fixture();
  chatStore.saveHybrid(chat.id, { ...chatStore.getChat(chat.id)!.hybrid!, active:"ilm", selection:"ilm" });
  const offline = fauxAssistantMessage("", { stopReason: "error", errorMessage: "Offline" });
  for (const [text, limited] of [
    ["TWF\nv = -3 m/s", true], ["Warum ist mein Vorzeichen falsch, TWF", true], ["Wo anfangen?", true],
    ["Korrigiere meinen Lösungsweg", false], ["Warum gilt das?", false],
  ] as const) {
    await turn({type:"text",text}, offline);
    assert.equal(builds.at(-1)?.limitedHelp, limited, text);
    assert.equal((await turn({type:"retry"})).status, 200);
    assert.equal(builds.at(-1)?.limitedHelp, limited, "retry: " + text);
  }
});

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
  assert.equal((await turn({ type: "text", text: "Lernkarte fortsetzen" })).status, 200);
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
  await turn({ type: "text", text: "Was ist eine Kraft?", learningInterruption: true });
  assert.equal((await turn({ type: "text", text: "weiter" })).status, 200);
  assert.equal(chatStore.getChat(chat.id)?.hybrid?.active, "teach");
  const { danglingQuestionOf } = await import("../src/core/native-messages.ts");
  const { projectFlowMessages } = await import("../src/core/ilm-routing.ts");
  const saved = chatStore.getChat(chat.id)!;
  assert.equal(danglingQuestionOf(projectFlowMessages(saved.messages, saved.hybrid?.ownership ?? {}, "teach", "teach"))?.toolCallId, "card");
});

test("W1 A: an unrelated ILM task cannot reveal a paused practice solution", async () => {
  const { chat, chatStore, turn, builds } = await fixture();
  const { activeProblemOf } = await import("../src/core/native-messages.ts");
  await turn({ type:"text", text:"Gib mir eine Kraftaufgabe" }, fauxAssistantMessage([
    fauxToolCall("problem", { statement:"Berechne die Kraft", mode:"recall", modelSolution:"PRIVATE_FORCE_MARKER" }, { id:"p1" }),
  ], {stopReason:"toolUse"}));
  await turn({type:"text", text:"Was bedeutet die Kreisfläche?", learningInterruption:true});
  await turn({type:"text", text:"TWF zu meiner Kreisaufgabe: Radius 2 cm, Durchmesser 4 cm."});
  assert.equal(chatStore.getChat(chat.id)?.hybrid?.active, "ilm");
  assert.doesNotMatch(JSON.stringify(builds.at(-1)?.messages), /PRIVATE_FORCE_MARKER/);
  assert.equal((await turn({type:"text",text:"Löse vollständig"})).status, 200);
  assert.equal(builds.at(-1)?.revealedSolution, undefined);
  assert.doesNotMatch(JSON.stringify(builds.at(-1)?.messages), /PRIVATE_FORCE_MARKER/);
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId, "p1");
  assert.equal((await turn({type:"text",text:"Lernkarte fortsetzen"})).status, 200);
  assert.equal((await turn({type:"thinking",problemCallId:"p1",text:"Löse vollständig"})).status, 200);
  assert.equal(builds.at(-1)?.revealedSolution, "PRIVATE_FORCE_MARKER");
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages), null);
  assert.equal((await turn({type:"thinking",problemCallId:"p1",text:"Löse vollständig"})).status, 400);
});

test("W1 A: a separate process preserves the paused attempt after an unrelated reveal", async () => {
  const { chat, chatStore, turn } = await fixture();
  await turn({type:"text",text:"Gib mir eine Kraftaufgabe"}, fauxAssistantMessage([
    fauxToolCall("problem", {statement:"Berechne die Kraft",mode:"recall",modelSolution:"PRIVATE_RESTART"}, {id:"restart-p1"}),
  ], {stopReason:"toolUse"}));
  await turn({type:"text",text:"Was bedeutet die Kreisfläche?",learningInterruption:true});
  await turn({type:"text",text:"Berechne die Kreisfläche mit r = 4"});
  const child = `
    import assert from "node:assert/strict";
    import {createFauxCore, fauxAssistantMessage, fauxText} from "@earendil-works/pi-ai";
    import {handleChatInput} from "./src/server/chat-handler.ts";
    import {chatStore} from "./src/store/chats.ts";
    import {activeProblemOf} from "./src/core/native-messages.ts";
    import {createTeacherAgent} from "./src/agent/teacher-agent.ts";
    const id = process.env.FIXTURE_CHAT_ID;
    const core = createFauxCore({});
    core.setResponses([fauxAssistantMessage([fauxText("Synthetic circle answer")])]);
    let built = false;
    const response = await handleChatInput(id, {type:"text",text:"Löse vollständig"}, opts => {
      built = true;
      assert.equal(opts.revealedSolution, undefined);
      assert.doesNotMatch(JSON.stringify(opts.messages), /PRIVATE_RESTART/);
      return createTeacherAgent(undefined, {engine:{model:core.getModel(),streamFn:core.streamSimple},messages:opts.messages});
    });
    assert.equal(response.status, 200);
    await response.text();
    assert.ok(built);
    assert.equal(activeProblemOf(chatStore.getChat(id).messages)?.toolCallId, "restart-p1");
    console.log("RESTART_PROTECTED");
  `;
  const {stdout} = await promisify(execFile)(process.execPath, ["--import","tsx","--input-type=module","-e",child], {
    cwd:process.cwd(), timeout:25000,
    env:{NODE_ENV:"test", PATH:process.env.PATH, HOME:root, LH_DATA_DIR:path.join(root,"data"),
      LH_AUTH_FILE:path.join(root,"auth","auth.json"), OPENROUTER_API_KEY:"test-key", FIXTURE_CHAT_ID:chat.id},
  });
  assert.match(stdout,/RESTART_PROTECTED/);
  const {activeProblemOf} = await import("../src/core/native-messages.ts");
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId,"restart-p1");
  assert.equal((await turn({type:"text",text:"Lernkarte fortsetzen"})).status,200);
  assert.equal((await turn({type:"thinking",problemCallId:"restart-p1",text:"Löse vollständig"})).status,200);
});

test("W1 B: direct and explicitly linked correction reveal the same practice occurrence once", async () => {
  for (const route of ["direct", "correction", "hint"] as const) {
    const { chat, chatStore, turn, builds } = await fixture();
    const { activeProblemOf } = await import("../src/core/native-messages.ts");
    await turn({type:"text",text:"Gib mir eine Aufgabe"}, fauxAssistantMessage([
      fauxToolCall("problem", {statement:"Berechne die Kraft", mode:"recall",modelSolution:"PRIVATE_B"}, {id:"p1"}),
    ], {stopReason:"toolUse"}));
    if (route === "correction") {
      assert.equal((await turn({type:"text",text:"Korrigiere meinen Lösungsweg"})).status,200);
      assert.equal(builds.at(-1)?.revealedSolution, undefined);
      // The next request reads the persisted ownership from the JSON store.
    }
    if (route === "hint") await turn({type:"thinking",problemCallId:"p1",text:"TWF"});
    assert.equal((await turn({type:"text",text:"Löse vollständig"})).status,200);
    assert.equal(builds.at(-1)?.revealedSolution,"PRIVATE_B",route);
    assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages),null,route);
    assert.equal(chatStore.getChat(chat.id)!.messages.filter(m => m.role === "toolResult" && m.toolName === "conclude").length,1,route);
  }
});

test("W1 C: unbound correction requires a target and stale dock input cannot close a new attempt", async () => {
  const { chat, chatStore, turn, builds } = await fixture();
  const { activeProblemOf } = await import("../src/core/native-messages.ts");
  const pose = (id: string) => fauxAssistantMessage([
    fauxToolCall("problem", {statement:"Berechne die Kraft",mode:"recall",modelSolution:"PRIVATE_"+id}, {id}),
  ], {stopReason:"toolUse"});
  await turn({type:"text",text:"Gib mir eine Aufgabe"},pose("p1"));
  await turn({type:"text",text:"Korrigiere meinen Lösungsweg",learningInterruption:true});
  assert.equal((await turn({type:"text",text:"Löse vollständig"})).status,409);
  assert.equal(builds.at(-1)?.revealedSolution,undefined);
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId,"p1");
  await turn({type:"text",text:"Lernkarte fortsetzen"});
  await turn({type:"thinking",problemCallId:"p1",text:"Löse vollständig"});
  await turn({type:"next"},pose("p2"));
  assert.equal((await turn({type:"thinking",problemCallId:"p1",text:"Löse vollständig"})).status,400);
  assert.equal(activeProblemOf(chatStore.getChat(chat.id)!.messages)?.toolCallId,"p2");
});
