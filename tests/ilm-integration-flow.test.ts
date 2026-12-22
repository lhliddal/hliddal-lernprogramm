import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createFauxCore, fauxAssistantMessage, fauxText} from "@earendil-works/pi-ai";

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "ilm-integration-"));
process.env.LH_DATA_DIR = testDir;
process.env.LH_AUTH_FILE = path.join(testDir, "auth.json");
process.env.OPENROUTER_API_KEY = "test-key";
after(() => fs.rmSync(testDir, {recursive:true, force:true}));

test("hybrid persists one visible exchange per turn and returns to selected flow", async () => {
    const {chatStore} = await import("../src/store/chats.ts");
    const {handleChatInput} = await import("../src/server/chat-handler.ts");
    const {createTeacherAgent} = await import("../src/agent/teacher-agent.ts");
    const {isTurnRunning} = await import("../src/server/turn-liveness.ts");
    const chat = chatStore.createChat("synthetic", undefined, {selection:"auto", diagnosis:"active", checks:"adaptive"});
    chatStore.saveSettings(chat.id, {model:{provider:"openrouter", id:"z-ai/glm-5.3-flash"}});
    const seen: string[][] = [];
    const faux = createFauxCore({});
    faux.setResponses(Array.from({length: 5}, () => (context) => {
      seen.push(context.messages.map(m => JSON.stringify(m.content)));
      return fauxAssistantMessage([fauxText("Synthetic reply")]);
    }));
    for (const text of ["Hallo", "Bring mir Kräfte bei", "Warum gilt das?", "Gib mir eine Aufgabe", "Löse vollständig"]) {
      const res = await handleChatInput(chat.id, {type:"text", text}, opts =>
        createTeacherAgent(undefined, {engine:{model:faux.getModel(),streamFn:faux.streamSimple}, messages:opts.messages}));
      assert.equal(res.status, 200, await res.text());
      for (let i=0; isTurnRunning(chat.id) && i<100; i++) await new Promise(r=>setTimeout(r, 20));
      assert.equal(isTurnRunning(chat.id), false);
    }
    const saved = chatStore.getChat(chat.id)!;
    assert.equal(saved.messages.length, 10);
    assert.equal(new Set(saved.messages.map(m => m.id)).size, 10);
    assert.equal(saved.hybrid?.active, "ilm");
    assert.equal(seen.length, 5);
    assert.equal(Object.keys(saved.hybrid?.ownership ?? {}).length, 10);
});

test("foreign practice commitments stay hidden and return to their owner", async () => {
  const {projectFlowMessages, ownsOccurrence} = await import("../src/core/ilm-routing.ts");
  const messages = [
    {id:"question", role:"assistant", content:[{type:"toolCall",id:"p1",name:"problem",arguments:{statement:"Calculate force",modelSolution:"SECRET 6 N"}}]},
    {id:"response", role:"user", content:[{type:"text",text:"My approach is F=ma"}]},
    {id:"clarification", role:"assistant", content:[{type:"text",text:"Acceleration is change of velocity per time"}]},
  ] as unknown as import("../src/core/native-messages.ts").LhMessage[];
  const owners = {question:{owner:"practice" as const,shareable:true},response:{owner:"practice" as const},clarification:{owner:"ilm" as const,shareable:true}};
  const ilm = projectFlowMessages(messages, owners, "ilm", "teach");
  assert.doesNotMatch(JSON.stringify(ilm), /SECRET/);
    assert.deepEqual(ilm.map(m=>m.id), ["question","response","clarification"]);
    assert.doesNotMatch(JSON.stringify(ilm), /SECRET|toolCall/);
    assert.match(JSON.stringify(ilm), /Calculate force/);
  const practice = projectFlowMessages(messages, owners, "practice", "teach");
  assert.deepEqual(practice.map(m=>m.id), ["question","response"]);
  assert.equal(ownsOccurrence("ilm","practice","p1","p1"), false);
  assert.equal(ownsOccurrence("practice","practice","p1","p1"), true);
  assert.equal(ownsOccurrence("practice","practice","p1","stale"), false);
});

test("native teach question survives an attempted ILM interruption", async () => {
    const {chatStore} = await import("../src/store/chats.ts");
    const {handleChatInput} = await import("../src/server/chat-handler.ts");
    const {createTeacherAgent} = await import("../src/agent/teacher-agent.ts");
    const {createTeacherTools} = await import("../src/agent/tools.ts");
    const {jobStore} = await import("../src/store/jobs.ts");
    const {danglingQuestionOf} = await import("../src/core/native-messages.ts");
    const {fauxToolCall} = await import("@earendil-works/pi-ai");
    const {isTurnRunning} = await import("../src/server/turn-liveness.ts");
    const chat = chatStore.createChat("synthetic", undefined, {selection:"auto", diagnosis:"active", checks:"adaptive",active:"teach"});
    chatStore.saveSettings(chat.id,{model:{provider:"openrouter",id:"z-ai/glm-5.3-flash"}});
    chatStore.saveTree(chat.id,{nodes:[{id:"force",title:"Force"}],edges:[],version:1});
    const faux = createFauxCore({});
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("quiz",{question:"Which unit?",options:[{label:"Newton"},{label:"Joule"}],correctAnswer:"Newton",explanation:"Force unit.",type:"check",nodeId:"force"},{id:"quiz-1"})],{stopReason:"toolUse"}),
    ]);
    const res = await handleChatInput(chat.id,{type:"text",text:"Bring mir Kräfte bei"}, opts =>
      createTeacherAgent(undefined,{engine:{model:faux.getModel(),streamFn:faux.streamSimple},messages:opts.messages,
        tools:createTeacherTools({chatId:chat.id,chatStore,jobStore,spawn:()=>{}})}));
    assert.equal(res.status,200,await res.text());
    for (let i=0; isTurnRunning(chat.id) && i<100; i++) await new Promise(r=>setTimeout(r,20));
    assert.equal(danglingQuestionOf(chatStore.getChat(chat.id)!.messages)?.toolCallId,"quiz-1");
    const reply = createFauxCore({});
    reply.setResponses([fauxAssistantMessage([fauxText("Synthetic clarification")])]);
    const interrupt = await handleChatInput(chat.id,{type:"text",text:"Warum gilt diese Formel?"}, opts =>
      createTeacherAgent(undefined,{engine:{model:reply.getModel(),streamFn:reply.streamSimple},messages:opts.messages}));
    assert.equal(interrupt.status,200,await interrupt.text());
    for (let i=0; isTurnRunning(chat.id) && i<100; i++) await new Promise(r=>setTimeout(r,20));
    assert.equal(chatStore.getChat(chat.id)!.hybrid?.active,"ilm");
    assert.ok(chatStore.getChat(chat.id)!.messages.some(m => m.role === "assistant" && Array.isArray(m.content) && m.content.some(c => c.type === "toolCall" && c.id === "quiz-1")));
    const {buildAnswer, normalizeOptions, resolveCorrect} = await import("../src/core/question-core.ts");
    const options = normalizeOptions([{label:"Newton"},{label:"Joule"}]);
    const answer = buildAnswer({id:"quiz-1",kind:"quiz",question:"Which unit?",mode:"single-select",
      options,correctIndices:resolveCorrect("Newton",options).indices,explanation:"Force unit.",createdAt:new Date().toISOString()}, {values:["Newton"]});
    const stale = await handleChatInput(chat.id,{type:"answer",toolCallId:"quiz-1",answer});
    assert.equal(stale.status,400,"a paused card cannot be answered from the other flow");
    const resumed = await handleChatInput(chat.id,{type:"text",text:"weiter"});
    assert.equal(resumed.status,200,await resumed.text());
    const answerCore = createFauxCore({});
    answerCore.setResponses([fauxAssistantMessage([fauxText("Correct")])]);
    const answered = await handleChatInput(chat.id,{type:"answer",toolCallId:"quiz-1",answer}, opts =>
      createTeacherAgent(undefined,{engine:{model:answerCore.getModel(),streamFn:answerCore.streamSimple},messages:opts.messages}));
    assert.equal(answered.status,200,await answered.text());
    for (let i=0; isTurnRunning(chat.id) && i<100; i++) await new Promise(r=>setTimeout(r,20));
    assert.equal(chatStore.getChat(chat.id)!.hybrid?.active,"teach");
});

test("practice hint and explicit reveal preserve the native attempt", async () => {
    const {chatStore} = await import("../src/store/chats.ts");
    const {handleChatInput} = await import("../src/server/chat-handler.ts");
    const {createPracticeAgent,createTeacherAgent} = await import("../src/agent/teacher-agent.ts");
    const {isTurnRunning} = await import("../src/server/turn-liveness.ts");
    const {activeProblemOf} = await import("../src/core/native-messages.ts");
    const {fauxToolCall} = await import("@earendil-works/pi-ai");
    const chat = chatStore.createChat("synthetic",undefined,{selection:"auto",diagnosis:"active",checks:"adaptive"});
    chatStore.saveSettings(chat.id,{model:{provider:"openrouter",id:"z-ai/glm-5.3-flash"}});
    const practice = createFauxCore({});
    practice.setResponses([
      fauxAssistantMessage([fauxToolCall("problem",{statement:"Find the force.",mode:"recall",modelSolution:"SECRET force equals mass times acceleration."},{id:"p1"})],{stopReason:"toolUse"}),
      fauxAssistantMessage([fauxText("Check the units.")]),
      fauxAssistantMessage([fauxToolCall("conclude",{outcome:"movedOn",verdict:"Requested full solution",rung:null,missClass:null,retest:false},{id:"c1"})],{stopReason:"toolUse"}),
      fauxAssistantMessage([fauxText("Full solution follows")]),
    ]);
    const ilm = createFauxCore({});
    ilm.setResponses([fauxAssistantMessage([fauxText("Full solution follows")])]);
    const seen: string[] = [];
    async function turn(text: string, usePractice: boolean) {
      const res = await handleChatInput(chat.id,{type:"text",text},opts=>{
        if(usePractice) return createPracticeAgent({chatId:chat.id,chatStore},{engine:{model:practice.getModel(),streamFn:practice.streamSimple},messages:opts.messages});
        seen.push(JSON.stringify(opts.messages));
        return createTeacherAgent(undefined,{engine:{model:ilm.getModel(),streamFn:ilm.streamSimple},messages:opts.messages});
      });
      assert.equal(res.status,200,await res.text());
      for(let i=0; isTurnRunning(chat.id) && i<100; i++) await new Promise(r=>setTimeout(r,20));
    }
    await turn("Gib mir eine Aufgabe",true);
    assert.ok(activeProblemOf(chatStore.getChat(chat.id)!.messages));
    await turn("TWF",true);
    assert.ok(activeProblemOf(chatStore.getChat(chat.id)!.messages));
    const visibleBeforeReveal = chatStore.getChat(chat.id)!.messages.filter(m => m.role === "user" || (m.role === "assistant" && Array.isArray(m.content) && m.content.every(c => c.type === "text")));
    assert.doesNotMatch(JSON.stringify(visibleBeforeReveal),/SECRET/);
    await turn("Löse vollständig",false);
    const final = chatStore.getChat(chat.id)!.messages;
    assert.equal(activeProblemOf(final),null);
    const conclusions = final.filter(m => m.role === "assistant" && Array.isArray(m.content) && m.content.some(c=>c.type === "toolCall" && c.name === "conclude"));
    assert.equal(conclusions.length,1,"one conclusion only");
});
