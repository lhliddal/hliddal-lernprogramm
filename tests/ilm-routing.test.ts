import test from "node:test";
import assert from "node:assert/strict";
import {learningRequest, isGroupedAssignment, resolveMode, projectFlowMessages, ownsOccurrence} from "../src/core/ilm-routing.ts";
import type {LhMessage} from "../src/core/native-messages.ts";

test("only Auto follows routing suggestions and otherwise preserves the active mode",()=>{
  assert.equal(resolveMode("auto","teach"),"teach");
  assert.equal(resolveMode("auto","teach","ilm"),"ilm");
  for (const selection of ["teach", "practice", "ilm"] as const) {
    for (const suggestion of ["teach", "practice", "ilm", undefined] as const)
      assert.equal(resolveMode(selection, "ilm", suggestion), selection);
  }
});
test("projection excludes foreign tool calls and results even if marked shareable",()=>{
  const messages = [
    {id:"a",role:"assistant",content:[{type:"toolCall",arguments:{modelSolution:"secret"}}]},
    {id:"b",role:"toolResult",content:[]},
    {id:"c",role:"assistant",content:[{type:"text",text:"visible"}]},
    {id:"d",role:"user",content:"own"},
  ] as unknown as LhMessage[];
  const owners = {a:{owner:"practice" as const,shareable:true},b:{owner:"practice" as const,shareable:true},c:{owner:"teach" as const,shareable:true}};
  assert.deepEqual(projectFlowMessages(messages,owners,"ilm","ilm").map(m=>m.id),["c","d"]);
  assert.deepEqual(projectFlowMessages(messages,owners,"practice","ilm").map(m=>m.id),["a","b","c"]);
});
test("stale occurrence rejected",()=>{
 assert.equal(ownsOccurrence("ilm","practice","p","p"),false);
 assert.equal(ownsOccurrence("practice","practice","p","q"),false);
 assert.equal(ownsOccurrence("practice","practice","p","p"),true);
});

test("attachments leave the learner's request intact and never release another task", () => {
  const file = "`/Users/learner/TWF series/course.pdf`";
  for (const prompt of ["Bring mir Kapitel 2.4 bei", "bringe mir Kapitel 2.4 bei", "Kannst du mir Kapitel 2.4 beibringen?"]) {
    assert.equal(learningRequest(prompt), "teach");
    assert.equal(learningRequest(file + "\n" + prompt), "teach");
  }
  assert.equal(learningRequest(file + " Gib mir eine Aufgabe"), "practice");
  assert.equal(learningRequest("Stell mir " + file + " eine Aufgabe"), "practice");
  assert.equal(learningRequest(file + " Was ist eine Matrix?"), "ilm");
  assert.equal(isGroupedAssignment(file + " Löse die Serie in Gruppen"), true);
  assert.equal(learningRequest(file + " Löse vollständig"), "ilm");
  assert.equal(learningRequest(file), undefined);
});
