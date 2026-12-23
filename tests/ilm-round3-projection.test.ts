import test from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { LhMessage } from "../src/core/native-messages.ts";
import { ANTIGRAVITY_PROVIDER, ANTIGRAVITY_POSE_UNSYNCHRONIZED, antigravityPoseErrorId } from "../src/core/contracts/antigravity.ts";
import { pendingActions, projectFlowMessages, type OwnershipMap } from "../src/core/ilm-routing.ts";
import { newGraphContextMessage, newThinkingMessage, newUserMessage, toLlmMessages } from "../src/core/native-messages.ts";
import { newCompactionMarker } from "../src/core/compaction.ts";
import { newSideThread, newSideQuestion, sideConversationEntries } from "../src/core/side-chat.ts";

test("map picks survive every flow projection without sharing private tool data", () => {
 const marker = newGraphContextMessage([{id:"n1",name:"Force",statement:"F = ma"}],["Force → acceleration"]) as LhMessage;
 const privateCall = {...fauxAssistantMessage([fauxToolCall("read",{path:"PRIVATE_PATH"},{id:"r1"})],{stopReason:"toolUse"}),id:"private"} as LhMessage;
 const ownership = {[marker.id]:{owner:"practice" as const}, private:{owner:"practice" as const}};
 for (const mode of ["ilm","teach","practice"] as const) {
  const projection = projectFlowMessages([marker,privateCall],ownership,mode,"teach");
  assert.equal(projection.filter(m => m.id === marker.id).length,1);
  assert.deepEqual(projection[0],marker);
  if (mode !== "practice") assert.doesNotMatch(JSON.stringify(projection),/PRIVATE_PATH/);
 }
});

test("compaction retains the map context exactly once on the model wire", () => {
 const marker = newGraphContextMessage([{id:"n1",name:"Force",statement:"F = ma"}],[]) as LhMessage;
 const discarded = newUserMessage("DISCARDED");
 const kept = newUserMessage("Continue");
 const compacted = newCompactionMarker("Prior work",{firstKeptMessageId:kept.id,tokensBefore:100,at:new Date().toISOString()}) as LhMessage;
 const ownership: OwnershipMap = {
  [marker.id]:{owner:"practice"}, [discarded.id]:{owner:"ilm"}, [kept.id]:{owner:"ilm"}, [compacted.id]:{owner:"ilm"},
 };
 for (const messages of [[marker,discarded,kept,compacted],[discarded,kept,marker,compacted]]) {
  const projection = projectFlowMessages(messages,ownership, "ilm","teach");
  const wire = JSON.stringify(toLlmMessages(projection));
  assert.equal((wire.match(/\[Session context\]/g) ?? []).length,1);
  assert.match(wire,/F = ma/);
  assert.match(wire,/Prior work/);
  assert.match(wire,/Continue/);
  assert.doesNotMatch(wire,/DISCARDED/);
 }
});

test("a host error closes the matching practice pose even in a teaching session", () => {
 const pose = {...fauxAssistantMessage([fauxToolCall("problem", {
  statement:"Calculate the force", modelSolution:"PRIVATE_SOLUTION",
 },{id:"p1"})],{stopReason:"toolUse"}),id:"pose",provider:ANTIGRAVITY_PROVIDER} as LhMessage;
 const error = {...fauxAssistantMessage([]),id:antigravityPoseErrorId(pose.id),provider:ANTIGRAVITY_PROVIDER,
  stopReason:"error",errorMessage:ANTIGRAVITY_POSE_UNSYNCHRONIZED} as LhMessage;
 const ack = {id:"ack",role:"toolResult",toolCallId:"p1",toolName:"problem",content:[],details:null,isError:false,timestamp:1} as LhMessage;
 const ownership: OwnershipMap = {pose:{owner:"practice"},ack:{owner:"practice"}};
 assert.equal(pendingActions([pose,ack], ownership, "teach").pending, "practice");
 assert.equal(pendingActions([pose,ack,error], ownership, "teach").pending, undefined);
 assert.equal(pendingActions([pose,ack,{...error,id:antigravityPoseErrorId("other")}], ownership, "teach").pending, "practice");
});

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
