import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ilm-safety-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth", "auth.json");
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("T20: compaction summarizes only the selected flow and cannot expose private tool arguments", async () => {
  const { chatStore } = await import("../src/store/chats.ts");
  const { newUserMessage, newCompactionMarker } = { ...await import("../src/core/native-messages.ts"), ...await import("../src/core/compaction.ts") };
  const { ensureCompacted } = await import("../src/server/compaction.ts");
  const { projectFlowMessages } = await import("../src/core/ilm-routing.ts");
  const chat = chatStore.createChat("synthetic", undefined, {selection:"auto", diagnosis:"active", checks:"adaptive", active:"teach"});
  const old = newUserMessage("old teaching " + "x".repeat(150_000));
  const privatePose = { ...fauxAssistantMessage([fauxToolCall("problem", {statement:"Question", modelSolution:"SECRET_PRIVATE_42"}, {id:"p1"})], {stopReason:"toolUse"}), id:"private" } as LhMessage;
  const teaching = { ...fauxAssistantMessage([fauxText("Teaching explanation")]), id:"teaching" } as LhMessage;
  const delivery = { ...fauxAssistantMessage([
    fauxToolCall("send_to_user", {message:"My public correction"}, {id:"ok"}),
    fauxToolCall("send_to_user", {message:"FAILED_OUTPUT"}, {id:"failed"}),
    fauxToolCall("send_to_user", {message:"UNCONFIRMED_OUTPUT"}, {id:"interrupted"}),
    fauxToolCall("read", {path:"PRIVATE_FILE"}, {id:"read"}),
  ], {stopReason:"toolUse"}), id:"delivery" } as LhMessage;
  const receipt = (id: string, isError: boolean): LhMessage => ({role:"toolResult", id, timestamp:1, toolName:"send_to_user", toolCallId:id, isError, content:[]});
  const recent = newUserMessage("recent " + "y".repeat(150_000));
  const messages = [old, privatePose, teaching, delivery, receipt("ok",false), receipt("failed",true), recent];
  const hybrid = { ...chat.hybrid!, ownership: {
    [old.id]: {owner:"teach" as const}, private: {owner:"practice" as const},
    teaching: {owner:"teach" as const}, delivery:{owner:"teach" as const}, [recent.id]: {owner:"teach" as const},
  }};
  chatStore.saveMessages(chat.id, messages, {hybrid});
  let prompt = "";
  await ensureCompacted({
    chatStore, flow:"teach", kind:"teach", modelId:"faux:test", thresholdTokens:1, systemPromptTokens:0,
    engine: {model:{provider:"faux", id:"test"}} as never,
    summarize: async p => {
      prompt = p;
      return { summary:"Safe teaching summary", usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}} };
    },
  }, chat.id);
  const saved = chatStore.getChat(chat.id)!;
  assert.ok(prompt.length > 0, "a real compaction ran");
  const handedOff = JSON.stringify(projectFlowMessages(saved.messages, saved.hybrid?.ownership ?? {}, "ilm", "teach"));
  for (const view of [prompt, handedOff]) {
    assert.match(view, /My public correction/);
    assert.doesNotMatch(view, /SECRET_PRIVATE_42|FAILED_OUTPUT|UNCONFIRMED_OUTPUT|PRIVATE_FILE|send_to_user/);
  }
  const marker = saved.messages.find(m => m.role === "custom" && m.customType === "compaction");
  assert.ok(marker);
  assert.equal(saved.hybrid?.ownership?.[marker.id]?.owner, "teach");
  assert.doesNotMatch(JSON.stringify(projectFlowMessages(saved.messages, saved.hybrid?.ownership ?? {}, "teach", "teach")), /SECRET_PRIVATE_42/);
  const unowned = newCompactionMarker("UNTRUSTED_SECRET", {firstKeptMessageId:old.id,tokensBefore:1,at:new Date().toISOString()});
  assert.doesNotMatch(JSON.stringify(projectFlowMessages([...messages, unowned], hybrid.ownership, "teach", "teach")), /UNTRUSTED_SECRET/);
});

test("T24: extraction sees Teach and ILM prose with native IDs, excluding Practice and isolation", async () => {
  const { teachingEvidenceMessages, coverageOf } = await import("../src/core/coverage.ts");
  const { transcriptView } = await import("../src/agent/subagents/extraction.ts");
  const { chatStore } = await import("../src/store/chats.ts");
  const chat = chatStore.createChat("synthetic", undefined, {selection:"auto", diagnosis:"active", checks:"adaptive"});
  const messages = ["TEACH_ONLY", "PRACTICE_ONLY", "ILM_ONLY"].map((text, i) => ({
    ...fauxAssistantMessage([fauxText(text)]), id:"m" + i,
  })) as LhMessage[];
  const record = { ...chat, messages, hybrid:{...chat.hybrid!, ownership:{
    m0:{owner:"teach" as const}, m1:{owner:"practice" as const}, m2:{owner:"ilm" as const,shareable:true},
  }}};
  const evidence = teachingEvidenceMessages(record);
  assert.deepEqual(evidence.map(m => m.id), ["m0", "m2"]);
  assert.equal(coverageOf(evidence, [], chat.id).uncoveredCount, 2);
  assert.match(transcriptView(record), /TEACHER \[m0\].*TEACH_ONLY/);
  assert.match(transcriptView(record), /TEACHER \[m2\].*ILM_ONLY/);
  assert.doesNotMatch(transcriptView(record), /PRACTICE_ONLY/);
  assert.deepEqual(teachingEvidenceMessages({...record, learningIsolated:true}), []);
  const legacy = { ...messages[1]!, id:"legacy" };
  const practiceStart = { ...record, kind:"practice" as const, messages:[legacy, ...messages] };
  assert.deepEqual(teachingEvidenceMessages(practiceStart).map(m => m.id), ["m0", "m2"]);
  assert.doesNotMatch(transcriptView(practiceStart), /PRACTICE_ONLY/);
  assert.deepEqual(teachingEvidenceMessages({...practiceStart, hybrid:undefined}), []);
  assert.deepEqual(teachingEvidenceMessages({...practiceStart, learningIsolated:true}), []);
  assert.deepEqual(teachingEvidenceMessages({...record, messages:[legacy]}), [legacy]);
});
