import test from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";
import { projectFlowMessages } from "../src/core/ilm-routing.ts";
import { newThinkingMessage, newUserMessage } from "../src/core/native-messages.ts";
import { newSideThread, newSideQuestion, sideConversationEntries } from "../src/core/side-chat.ts";

test("D: handoff shares visible task, learner work and mixed prose without private tool arguments", () => {
 const pose = {...fauxAssistantMessage([fauxToolCall("problem", {
  statement:"Calculate the force",modelSolution:"PRIVATE_SOLUTION",
 },{id:"p1"})],{stopReason:"toolUse"}),id:"pose"} as LhMessage;
 const attempt = newThinkingMessage("p1","My approach F = m / a");
 const image = newUserMessage("My handwritten attempt",[{type:"image",mimeType:"image/png",data:"aW1hZ2U="}]);
 const mixed = {...fauxAssistantMessage([fauxText("Visible explanation"),fauxToolCall("read",{path:"PRIVATE_PATH"},{id:"r1"})],{stopReason:"toolUse"}),id:"mixed"} as LhMessage;
 const ownership = {pose:{owner:"practice" as const},[attempt.id]:{owner:"practice" as const},[image.id]:{owner:"practice" as const},mixed:{owner:"ilm" as const,shareable:true}};
 for (const mode of ["ilm","teach"] as const) {
  const projection = projectFlowMessages([pose,attempt,image,mixed],ownership,mode,"teach");
  const text = JSON.stringify(projection);
  assert.match(text,/Calculate the force/);
  assert.match(text,/F = m \/ a/);
  assert.match(text,/Visible explanation/);
  assert.match(text,/My handwritten attempt/);
  assert.match(text,/aW1hZ2U=/);
  assert.doesNotMatch(text,/PRIVATE_SOLUTION/);
  if (mode === "teach") assert.doesNotMatch(text,/PRIVATE_PATH|toolCall/);
 }
});

test("D: side conversation updates survive a flow change without duplicate delivery", () => {
 const thread = newSideThread({messageId:"lesson",partId:"lesson-t0",blockIndex:0,blockText:"F = -kx"});
 thread.messages.push(newSideQuestion("Warum steht hier ein Minus?",["F = -kx"]));
 const updates = sideConversationEntries({messages:[],sideChats:[thread]});
 assert.equal(updates.length,1);
 const marker = updates[0]!;
 const ownership = {[marker.id]:{owner:"ilm" as const}};
 for (const mode of ["teach","practice","ilm"] as const) {
  const projection = projectFlowMessages([marker],ownership,mode,"teach");
  assert.match(JSON.stringify(projection),/Warum steht hier ein Minus/);
  assert.match(JSON.stringify(projection),/F = -kx/);
 }
 assert.equal(sideConversationEntries({messages:updates,sideChats:[thread]}).length,0);
});
