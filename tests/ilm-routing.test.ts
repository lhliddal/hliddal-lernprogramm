import test from "node:test";
import assert from "node:assert/strict";
import {resolveMode, projectFlowMessages, ownsOccurrence} from "../src/core/ilm-routing.ts";
import type {LhMessage} from "../src/core/native-messages.ts";

test("explicit requests override selection and auto preserves active",()=>{
  assert.equal(resolveMode("auto","teach"),"teach");
  assert.equal(resolveMode("practice","teach","ilm"),"ilm");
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
