import test from "node:test";
import assert from "node:assert/strict";
import {learningRequest, resolveMode, projectFlowMessages} from "../src/core/ilm-routing.ts";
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
test("attachments leave the learner's request intact and never release another task", () => {
  const file = "`/Users/learner/TWF series/course.pdf`";
  for (const prompt of ["Bring mir Kapitel 2.4 bei", "bringe mir Kapitel 2.4 bei", "Kannst du mir Kapitel 2.4 beibringen?"]) {
    assert.equal(learningRequest(prompt).mode, "teach");
    assert.equal(learningRequest(file + "\n" + prompt).mode, "teach");
  }
  assert.equal(learningRequest(file + " Gib mir eine Aufgabe").mode, "practice");
  assert.equal(learningRequest("Stell mir " + file + " eine Aufgabe").mode, "practice");
  assert.equal(learningRequest(file + " Was ist eine Matrix?").mode, "ilm");
  assert.equal(learningRequest(file + " Löse die Serie in Gruppen").mode, "ilm");
  assert.equal(learningRequest(file + " Löse vollständig").mode, "ilm");
  assert.equal(learningRequest(file).mode, undefined);
});

test("Auto separates ambiguous learning requests from actions and quoted examples", () => {
  for (const text of [
    "Ich möchte Kapitel 2.4 von Grund auf lernen",
    "Kannst du mir eine Aufgabe stellen?",
    "Übe mit mir gezielt meine Schwächen",
    "Mach mit mir eine Übungslektion zu Entropie",
    "Gib mir die Lösung der Aufgabe",
  ]) {
    assert.equal(learningRequest(text).mode, undefined);
    assert.ok(learningRequest(text).candidate, text);
  }
  for (const text of ["Ich habe TWF nicht verstanden", "Erklär mir das kurz", "Was bedeutet TWF?"])
    assert.equal(learningRequest(text).mode, "ilm");
  assert.equal(learningRequest("Gib mir eine Aufgabe ohne TWF").mode, "practice");
  assert.equal(learningRequest("TWF, ich verstehe den letzten Schritt nicht").help, "hint");
  assert.equal(learningRequest("«nicht» weiter").resume, undefined);
  assert.equal(learningRequest("Er sagte «Übe mit mir»").candidate, undefined);
  assert.equal(learningRequest("Ich bin über den Berg").candidate, undefined);
  assert.equal(learningRequest("`/home/lernen/aufgaben.pdf` danke dir").candidate, undefined);
  assert.equal(learningRequest("Lernen " + "x".repeat(500)).candidate, undefined);
});

test("Auto accepts only mode suggestions, never card commands, with one usage step per request", async () => {
  const {inferLearningMode} = await import("../src/agent/learning-intent.ts");
  const {createFauxCore, fauxAssistantMessage} = await import("@earendil-works/pi-ai");
  const core = createFauxCore({});
  const engine = {model: core.getModel(), streamFn: core.streamSimple};
  const signal = new AbortController().signal;
  let calls = 0;
  for (const text of ["teach", "practice", "ilm", "stay", "reveal", "resume", "twf", "teach and reveal"]) {
    core.setResponses([fauxAssistantMessage(text)]);
    const result = await inferLearningMode("Übe mit mir", engine, signal, () => { calls++; });
    assert.equal(result, ["teach", "practice", "ilm"].includes(text) ? text : undefined);
  }
  assert.equal(calls, 8);
  const failed = {...engine, streamFn: () => {throw Error("offline");}};
  assert.equal(await inferLearningMode("Übe mit mir", failed, signal, () => {}), undefined);
  await assert.rejects(inferLearningMode("Übe mit mir", failed, AbortSignal.abort(), () => {}), /abort/i);
});
