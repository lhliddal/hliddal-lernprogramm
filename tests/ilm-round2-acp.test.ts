import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "lh-ilm-acp-"));
const oldPath = process.env.PATH;
const bin = join(scratch, "bin");
mkdirSync(bin);
const log = join(scratch, "prompts");
const sessions = join(scratch, "sessions");
const scriptStep = join(scratch, "step.json");
const toolLog = join(scratch, "tools");
const registryLog = join(scratch, "registry");
const configLog = join(scratch, "configs");
const script = join(scratch, "fixture.cjs");
writeFileSync(log, "");
writeFileSync(sessions, "");
writeFileSync(toolLog, "");
writeFileSync(registryLog, "");
writeFileSync(configLog, "");
writeFileSync(script, `
const fs = require('node:fs');
let server;
if (process.argv.includes('--version')) { console.log('1.5.28'); process.exit(); }
require('node:readline').createInterface({input:process.stdin}).on('line', async line => {
 const {id,method,params} = JSON.parse(line);
 const send = obj => process.stdout.write(JSON.stringify(obj)+'\\n');
 const reply = result => send({jsonrpc:'2.0',id,result});
 if (method === 'initialize') reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server',version:'1.5.28'},agentCapabilities:{promptCapabilities:{image:true},mcpCapabilities:{http:true},sessionCapabilities:{resume:{},close:{}}}});
 else if (method === 'session/new' || method === 'session/resume') {
   server = params.mcpServers?.[0];
   if (server) fs.appendFileSync(${JSON.stringify(sessions)}, method+'\\n');
   if (server) fs.appendFileSync(${JSON.stringify(configLog)}, JSON.stringify(params._meta ?? {})+'\\n');
   if (server) {
     const response = await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:0,method:'tools/list',params:{}})});
     const {result} = await response.json();
     fs.appendFileSync(${JSON.stringify(registryLog)}, JSON.stringify(result.tools.map(tool => tool.name))+'\\n');
   }
   reply({sessionId:'fixture-session',configOptions:[{id:'model',type:'select',currentValue:'fixture-model',options:[{value:'fixture-model',name:'Fixture model'}]}]});
 } else if (method === 'session/prompt') {
   fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(params.prompt)+'\\n');
   if (fs.existsSync(${JSON.stringify(scriptStep)})) {
     const step = JSON.parse(fs.readFileSync(${JSON.stringify(scriptStep)},'utf8'));
     for (const call of step.calls ?? []) {
       const response = await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:call})});
       const result = (await response.json()).result;
       fs.appendFileSync(${JSON.stringify(toolLog)},JSON.stringify({call,result})+'\\n');
       if (result?.isError) return reply({stopReason:'refusal'});
     }
     if (step.text) send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:step.text}}}});
     return reply({stopReason:step.stop ?? 'end_turn',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
   }
   if (params.prompt.some(block => block.text?.trim() === 'Bring mir Kräfte bei')) {
     const response = await fetch(server.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:server.headers[0].value},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'ask_user_question',arguments:{question:'Was ist eine Kraft?'}}})});
     const tool = (await response.json()).result;
     return reply({stopReason:tool?.isError?'refusal':'cancelled',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
   }
   send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'fixture-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Synthetic native answer'}}}});
   reply({stopReason:'end_turn',usage:{inputTokens:4,outputTokens:2,totalTokens:6}});
 } else if (method === 'session/close') reply({});
});
`);
writeFileSync(join(bin, "agy"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`, {mode:0o700});
process.env.PATH = `${bin}:${oldPath}`;
process.env.LH_DATA_DIR = scratch;
process.env.LH_AUTH_FILE = join(scratch, "auth.json");
writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => { process.env.PATH = oldPath; rmSync(scratch, {recursive:true, force:true}); });

test("T01/T14: default hybrid created via API accepts first and subsequent native turns", {timeout:30000}, async () => {
 const {settingsStore} = await import("../src/store/settings.ts");
 const {refreshAntigravityCatalog} = await import("../src/server/antigravity-config.ts");
 const {chatStore} = await import("../src/store/chats.ts");
 const {handleChatInput} = await import("../src/server/chat-handler.ts");
 const {runningTurn} = await import("../src/server/turn-runs.ts");
 const {closeLiveAcpSession} = await import("../src/agent/antigravity/acp-agent.ts");
 const {POST} = await import("../app/api/chats/route.ts");
 settingsStore.writeSettings({version:1,antigravity:{enabled:true}});
 const status = await refreshAntigravityCatalog();
 assert.equal(status.state,"meets-minimum");
 assert(status.modelCount);
 const created = await POST(new Request("http://localhost/api/chats",{method:"POST",body:JSON.stringify({title:"Synthetic"})}));
 const {id} = await created.json();
 chatStore.saveSettings(id,{model:{provider:"antigravity",id:"fixture-model"},thinkingLevel:"off"});
 try {
  for (const text of ["Hallo", "Warum gilt das, TWF"]) {
   const response = await handleChatInput(id,{type:"text",text});
   assert.equal(response.status,200,await response.text());
   const handle = runningTurn(id);
   assert(handle);
   assert.match(await new Response(handle.subscribe()).text(),/Synthetic native answer/);
  }
  const prompts = readFileSync(log,"utf8").trim().split("\n");
  assert.equal(prompts.length,2);
  const {LIMITED_HELP_REMINDER} = await import("../src/agent/ilm/instructions.ts");
  assert.deepEqual(prompts.map(prompt => prompt.includes(LIMITED_HELP_REMINDER)),[false,true]);
 } finally { await closeLiveAcpSession(id); }
});

test("T14/T17: native provider switches flows and reopens the persisted chat", {timeout:60000}, async () => {
 const {settingsStore} = await import("../src/store/settings.ts");
 const {refreshAntigravityCatalog} = await import("../src/server/antigravity-config.ts");
 const {chatStore} = await import("../src/store/chats.ts");
 const {handleChatInput} = await import("../src/server/chat-handler.ts");
 const {runningTurn} = await import("../src/server/turn-runs.ts");
 const {closeLiveAcpSession} = await import("../src/agent/antigravity/acp-agent.ts");
 const {POST} = await import("../app/api/chats/route.ts");
 settingsStore.writeSettings({version:1,antigravity:{enabled:true}});
 await refreshAntigravityCatalog();
 const created = await POST(new Request("http://localhost/api/chats",{method:"POST",body:JSON.stringify({title:"Switch fixture"})}));
 const {id} = await created.json();
 chatStore.saveSettings(id,{model:{provider:"antigravity",id:"fixture-model"},thinkingLevel:"off"});
 const start = readFileSync(log,"utf8").length;
 const sessionStart = readFileSync(sessions,"utf8").length;
 try {
  const {danglingQuestionOf} = await import("../src/core/native-messages.ts");
  const {projectFlowMessages} = await import("../src/core/ilm-routing.ts");
  const pendingTeach = () => {
   const saved = chatStore.getChat(id)!;
   return danglingQuestionOf(projectFlowMessages(saved.messages,saved.hybrid?.ownership ?? {},"teach","teach"));
  };
  async function turn(input: Parameters<typeof handleChatInput>[1]) {
   const response = await handleChatInput(id,input);
   assert.equal(response.status,200,await response.text());
   const handle = runningTurn(id);
   if (!handle) return ""; // Local resume changes the active flow without a model turn.
   const wire = await new Response(handle.subscribe()).text();
   await closeLiveAcpSession(id);
   return wire;
  }
  await turn({type:"text",text:"Bring mir Kräfte bei"});
  const pending = pendingTeach();
  assert(pending, "native question is persisted");
  assert.match(await turn({type:"text",text:"Warum gilt das?"}),/Synthetic native answer/);
  await turn({type:"text",text:"weiter"});
  assert.equal(pendingTeach()?.toolCallId,pending.toolCallId);
  assert(chatStore.getChat(id)?.antigravityResume, "native projection persisted across restart");
  const answer = {kind:"ask" as const,questionText:"Was ist eine Kraft?",dontKnow:false,answers:[],text:"Eine Wechselwirkung",answeredAt:new Date().toISOString()};
  await turn({type:"answer",toolCallId:pending.toolCallId,answer});
  assert.equal(pendingTeach(),null);
  const duplicate = await handleChatInput(id,{type:"answer",toolCallId:pending.toolCallId,answer});
  assert.equal(duplicate.status,400);
  assert.equal(readFileSync(log,"utf8").slice(start).trim().split("\n").length,3);
  assert.deepEqual(readFileSync(sessions,"utf8").slice(sessionStart).trim().split("\n"),
   ["session/new","session/new","session/new"], "different flow instructions require a fresh native session");
  assert.equal(chatStore.getChat(id)?.messages.filter(m=>m.role==="user").length,3);
 } finally { await closeLiveAcpSession(id); }
});

test("R7: complete native tutoring sequence with a synthetic source and cold ACP processes", {timeout:90000}, async () => {
 const {settingsStore} = await import("../src/store/settings.ts");
 const {refreshAntigravityCatalog} = await import("../src/server/antigravity-config.ts");
 const {chatStore} = await import("../src/store/chats.ts");
 const {handleChatInput} = await import("../src/server/chat-handler.ts");
 const {runningTurn} = await import("../src/server/turn-runs.ts");
 const {closeLiveAcpSession} = await import("../src/agent/antigravity/acp-agent.ts");
 const {activeProblemOf,danglingQuestionOf} = await import("../src/core/native-messages.ts");
 const {projectFlowMessages} = await import("../src/core/ilm-routing.ts");
 const {POST} = await import("../app/api/chats/route.ts");
 const {discardChatDeliveries} = await import("../src/server/jobs.ts");
 settingsStore.writeSettings({version:1,antigravity:{enabled:true}});
 await refreshAntigravityCatalog();
 const created = await POST(new Request("http://localhost/api/chats",{method:"POST",body:JSON.stringify({title:"R7 fixture"})}));
 const {id} = await created.json();
 chatStore.saveSettings(id,{model:{provider:"antigravity",id:"fixture-model"},thinkingLevel:"off"});
 const source = join(scratch,"Grundlagen-A.txt");
 const pdf = join(scratch,"F1.pdf");
 copyFileSync(join(process.cwd(),"tests/fixtures/F1.pdf"),pdf);
 writeFileSync(source,"2.1 Kräfte\nF = m · a bei konstanter Masse.\n2.2 Gewichtskraft\n");
 const call = (name:string, arguments_:Record<string,unknown>) => ({name,arguments:arguments_});
 const step = (calls:ReturnType<typeof call>[], text?:string, stop?:string) => writeFileSync(scriptStep,JSON.stringify({calls,text,stop}));
 const record = () => chatStore.getChat(id)!;
 const flow = (mode:"teach"|"practice"|"ilm") => projectFlowMessages(record().messages,record().hybrid?.ownership ?? {},mode,"teach");
 async function turn(input:Parameters<typeof handleChatInput>[1]) {
  const response = await handleChatInput(id,input);
  assert.equal(response.status,200,await response.text());
  const handle = runningTurn(id);
  const wire = handle ? await new Response(handle.subscribe()).text() : "";
  await closeLiveAcpSession(id);
  return wire;
 }
 try {
  step([call("read",{path:source})],"Die Kraft ist proportional zur Beschleunigung.");
  const firstWire = await turn({type:"text",text:`Quelle ${pdf}, Lesekopie ${source}. Direkte Frage: Was gilt für Kraft?`});
  assert(JSON.stringify(record().messages).includes(pdf),"the assigned PDF reference persists");
  assert(JSON.stringify(flow("teach")).includes(pdf),"the source reference remains available to teaching");
  assert.match(readFileSync(toolLog,"utf8"),/konstanter Masse/,"native read returns the assigned source");
  step([call("probe_done",{assessment:{strands:[{strand:"Kräfte",assessment:"Grundlagen vorhanden."}]}})],"Wir beginnen mit Kräften.");
  await turn({type:"text",text:"Bring mir Kräfte bei"});
  step([call("plan_init",{mermaid:"graph TD\n  kraft[Kraft] --> masse[Masse]"}),call("ask_user_question",{question:"Was ist eine Kraft?"})],undefined,"cancelled");
  const teachWire = await turn({type:"text",text:"Beginne den Plan."});
  const pending = danglingQuestionOf(flow("teach"));
  assert(pending,"native teach question is open: " + firstWire.slice(-1000) + teachWire.slice(-1000) + readFileSync(toolLog,"utf8").slice(-2000));
  assert(record().tree?.nodes.length,"native plan persisted: " + teachWire.slice(-1000) + readFileSync(toolLog,"utf8").slice(-3000));
  const foreignPromptStart = readFileSync(log,"utf8").length;
  const foreignConfigStart = readFileSync(configLog,"utf8").length;
  step([],"Die Kraft bewirkt eine Beschleunigung.");
  await turn({type:"text",text:"Warum gilt das?"});
  assert.doesNotMatch(readFileSync(log,"utf8").slice(foreignPromptStart),/SECRET/);
  assert.doesNotMatch(readFileSync(configLog,"utf8").slice(foreignConfigStart),/SECRET/);
  await turn({type:"text",text:"weiter"});
  assert.equal(danglingQuestionOf(flow("teach"))?.toolCallId,pending.toolCallId);
  step([call("problem",{statement:"Berechne die Kraft für 2 kg und 3 m/s².",mode:"composition",modelSolution:"SECRET: F = 2 kg · 3 m/s² = 6 N."})],undefined,"cancelled");
  await turn({type:"text",text:"Gib mir eine Aufgabe"});
  const problem = activeProblemOf(flow("practice"));
  assert(problem,"native practice problem persisted");
  const helpConfigStart = readFileSync(configLog,"utf8").length;
  step([],"Der Ansatz passt.");
  await turn({type:"thinking",problemCallId:problem.toolCallId,text:"TWF: F = m · a"});
  assert.equal(activeProblemOf(flow("practice"))?.toolCallId,problem.toolCallId);
  assert.match(readFileSync(configLog,"utf8").slice(helpConfigStart),/Lass die Karte offen/);
  step([],"Prüfe die Einheit der Beschleunigung.");
  await turn({type:"thinking",problemCallId:problem.toolCallId,text:"Bitte nicht lösen, nur ein Tipp. F = m / a."});
  assert.equal(activeProblemOf(flow("practice"))?.toolCallId,problem.toolCallId);
  step([],"F = 2 kg · 3 m/s² = 6 N.");
  assert.match(await turn({type:"text",text:"Löse vollständig"}),/6 N/);
  assert.equal(activeProblemOf(flow("practice")),null);
  step([call("problem",{statement:"Berechne die Kraft für 4 kg und 2 m/s².",mode:"composition",modelSolution:"SECRET2: 8 N."})],undefined,"cancelled");
  await turn({type:"next"});
  const second = activeProblemOf(flow("practice"));
  assert(second);
  step([call("conclude",{outcome:"solved",verdict:"Richtig.",rung:null,missClass:null,retest:false})],"Richtig, 8 N.");
  await turn({type:"thinking",problemCallId:second.toolCallId,text:"4 kg · 2 m/s² = 8 N"});
  assert.equal(activeProblemOf(flow("practice")),null);
  await turn({type:"text",text:"weiter"});
  assert.equal(danglingQuestionOf(flow("teach"))?.toolCallId,pending.toolCallId);
  step([],"Eine Wechselwirkung.");
  await turn({type:"answer",toolCallId:pending.toolCallId,answer:{kind:"ask",questionText:"Was ist eine Kraft?",dontKnow:false,answers:[],text:"Eine Wechselwirkung",answeredAt:new Date().toISOString()}});
  assert.equal(danglingQuestionOf(flow("teach")),null);
  assert.equal(record().hybrid?.active,"teach");
  const conclusions = flow("practice").flatMap(m=>m.role==="assistant"?m.content.filter(c=>c.type==="toolCall" && c.name==="conclude"):[]);
  assert.equal(conclusions.length,2,"one reveal and one normal conclusion");
 } finally {
  discardChatDeliveries(id);
  rmSync(scriptStep,{force:true});
  await closeLiveAcpSession(id);
 }
});

test("Antigravity quota diagnostic is a failed turn, never a resumable answer", {timeout:30000}, async () => {
 const {settingsStore} = await import("../src/store/settings.ts");
 const {refreshAntigravityCatalog} = await import("../src/server/antigravity-config.ts");
 const {chatStore} = await import("../src/store/chats.ts");
 const {handleChatInput} = await import("../src/server/chat-handler.ts");
 const {runningTurn} = await import("../src/server/turn-runs.ts");
 const {closeLiveAcpSession} = await import("../src/agent/antigravity/acp-agent.ts");
 const {POST} = await import("../app/api/chats/route.ts");
 settingsStore.writeSettings({version:1,antigravity:{enabled:true}});
 await refreshAntigravityCatalog();
 const created = await POST(new Request("http://localhost/api/chats",{method:"POST",body:JSON.stringify({title:"Quota fixture"})}));
 const {id} = await created.json();
 chatStore.saveSettings(id,{model:{provider:"antigravity",id:"fixture-model"},thinkingLevel:"off"});
 const quota = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 47h31m37s.";
 async function turn(input:Parameters<typeof handleChatInput>[1]) {
  const response = await handleChatInput(id,input);
  assert.equal(response.status,200,await response.text());
  const handle = runningTurn(id);
  assert(handle);
  await new Response(handle.subscribe()).text();
  await closeLiveAcpSession(id);
 }
 try {
  writeFileSync(scriptStep,JSON.stringify({text:"\n" + quota + "\n"}));
  await turn({type:"text",text:"Hallo"});
  const failed = chatStore.getChat(id)!;
  const last = failed.messages.at(-1);
  assert(last?.role === "assistant" && last.stopReason === "error");
  assert.match(last.errorMessage ?? "",/Individual quota reached/);
  assert.equal(failed.antigravityResume,undefined);
  assert.doesNotMatch(JSON.stringify(last.content),/Individual quota reached/);
  writeFileSync(scriptStep,JSON.stringify({text:"Die Meldung lautet: " + quota}));
  await turn({type:"retry"});
  const retried = chatStore.getChat(id)!;
  const reply = retried.messages.at(-1);
  assert(reply?.role === "assistant" && reply.stopReason === "stop");
  assert(retried.antigravityResume);
 } finally { rmSync(scriptStep,{force:true}); await closeLiveAcpSession(id); }
});

test("T17: a new Node process resumes the saved hybrid question in the same profile", {timeout:30000}, async () => {
 const {settingsStore} = await import("../src/store/settings.ts");
 const {refreshAntigravityCatalog} = await import("../src/server/antigravity-config.ts");
 const {chatStore} = await import("../src/store/chats.ts");
 const {handleChatInput} = await import("../src/server/chat-handler.ts");
 const {runningTurn} = await import("../src/server/turn-runs.ts");
 const {closeLiveAcpSession} = await import("../src/agent/antigravity/acp-agent.ts");
 const {danglingQuestionOf} = await import("../src/core/native-messages.ts");
 const {POST} = await import("../app/api/chats/route.ts");
 settingsStore.writeSettings({version:1,antigravity:{enabled:true}});
 await refreshAntigravityCatalog();
 const created = await POST(new Request("http://localhost/api/chats",{method:"POST",body:JSON.stringify({title:"Restart fixture"})}));
 const {id} = await created.json();
 chatStore.saveSettings(id,{model:{provider:"antigravity",id:"fixture-model"},thinkingLevel:"off"});
 const response = await handleChatInput(id,{type:"text",text:"Bring mir Kräfte bei"});
 assert.equal(response.status,200,await response.text());
 const handle = runningTurn(id);
 assert(handle);
 await new Response(handle.subscribe()).text();
 await closeLiveAcpSession(id);
 const saved = chatStore.getChat(id)!;
 const pending = danglingQuestionOf(saved.messages);
 assert(pending);
 assert(saved.antigravityResume);
 const child = `
 import assert from "node:assert/strict";
 const {refreshAntigravityCatalog} = await import("./src/server/antigravity-config.ts");
 const {chatStore} = await import("./src/store/chats.ts");
 const {handleChatInput} = await import("./src/server/chat-handler.ts");
 const {runningTurn} = await import("./src/server/turn-runs.ts");
 const {closeLiveAcpSession} = await import("./src/agent/antigravity/acp-agent.ts");
 const {danglingQuestionOf} = await import("./src/core/native-messages.ts");
 const {projectFlowMessages} = await import("./src/core/ilm-routing.ts");
 const id = process.env.FIXTURE_CHAT_ID;
 await refreshAntigravityCatalog();
 const pending = () => {
  const saved = chatStore.getChat(id);
  return danglingQuestionOf(projectFlowMessages(saved.messages,saved.hybrid.ownership ?? {},"teach","teach"));
 };
 const expected = process.env.FIXTURE_QUESTION_ID;
 assert.equal(pending()?.toolCallId,expected);
 const turn = async input => {
  const response = await handleChatInput(id,input);
  assert.equal(response.status,200,await response.text());
  const handle = runningTurn(id);
  if (handle) await new Response(handle.subscribe()).text();
  await closeLiveAcpSession(id);
 };
 await turn({type:"text",text:"Warum gilt das?"});
 await turn({type:"text",text:"weiter"});
 assert.equal(pending()?.toolCallId,expected);
 await turn({type:"answer",toolCallId:expected,answer:{kind:"ask",questionText:"Was ist eine Kraft?",dontKnow:false,answers:[],text:"Eine Wechselwirkung",answeredAt:new Date().toISOString()}});
 assert.equal(pending(),null);
 assert(chatStore.getChat(id).antigravityResume);
 console.log("RESTART_CONFIRMED");
 `;
 const {stdout} = await promisify(execFile)(process.execPath,["--import","tsx","--input-type=module","-e",child],{
  cwd:process.cwd(),env:{...process.env,FIXTURE_CHAT_ID:id,FIXTURE_QUESTION_ID:pending.toolCallId},encoding:"utf8",timeout:25000,
 });
 assert.match(stdout,/RESTART_CONFIRMED/);
 assert.equal(chatStore.getChat(id)?.hybrid?.active,"teach");
});

test("S4 A–F: synthetic help, correction, lesson, series and source handoffs", {timeout:120000}, async () => {
 const {settingsStore} = await import("../src/store/settings.ts");
 const {refreshAntigravityCatalog} = await import("../src/server/antigravity-config.ts");
 const {chatStore} = await import("../src/store/chats.ts");
 const {handleChatInput} = await import("../src/server/chat-handler.ts");
 const {runningTurn} = await import("../src/server/turn-runs.ts");
 const {closeLiveAcpSession} = await import("../src/agent/antigravity/acp-agent.ts");
 const {activeProblemOf, activeProblemOccurrenceOf, danglingQuestionOf} = await import("../src/core/native-messages.ts");
 const {projectFlowMessages} = await import("../src/core/ilm-routing.ts");
 const {discardChatDeliveries} = await import("../src/server/jobs.ts");
 const {POST} = await import("../app/api/chats/route.ts");
 settingsStore.writeSettings({version:1,antigravity:{enabled:true}});
 await refreshAntigravityCatalog();
 const created = await POST(new Request("http://localhost/api/chats",{method:"POST",body:JSON.stringify({title:"A–F synthetic"})}));
 const {id} = await created.json();
 chatStore.saveSettings(id,{model:{provider:"antigravity",id:"fixture-model"},thinkingLevel:"off"});
 const source = join(scratch,"round3-grundlagen.txt");
 const second = join(scratch,"round3-grundlagen-neu.txt");
 const exam = join(scratch,"round3-pruefung.txt");
 const solution = join(scratch,"round3-loesungsbogen.txt");
 writeFileSync(source,"Grundlagen A, 2.1 Kräfte: F = m · a bei konstanter Masse. 2.2 Gewichtskraft: F_G = m · g.");
 writeFileSync(second,"Grundlagen B, 3.1 Kraft: F = m · a. 3.2 Vorzeichen: positive Richtung nach oben.");
 writeFileSync(exam,"A1: F=ma? korrekt, unsicher. A2: F=m/a, Folgefehler. B1: gültiger Alternativweg. B2: leer.");
 writeFileSync(solution,"A1 und A2: F=m·a. B1: alternativer Ansatz zulässig. B2: unbearbeitet.");
 const call = (name:string, arguments_:Record<string,unknown>) => ({name,arguments:arguments_});
 const step = (calls:ReturnType<typeof call>[], text?:string, stop?:string) => writeFileSync(scriptStep,JSON.stringify({calls,text,stop}));
 const record = () => chatStore.getChat(id)!;
 const flow = (mode:"teach"|"practice"|"ilm") => projectFlowMessages(record().messages,record().hybrid?.ownership ?? {},mode,"teach");
 async function turn(input:Parameters<typeof handleChatInput>[1]) {
  const response = await handleChatInput(id,input);
  assert.equal(response.status,200,await response.text());
  const handle = runningTurn(id);
  const wire = handle ? await new Response(handle.subscribe()).text() : "";
  await closeLiveAcpSession(id);
  return wire;
 }
 const configStart = readFileSync(configLog,"utf8").length;
 try {
  // A: prefix, suffix and a dock submission all keep the same attempt.
  step([call("problem",{statement:"Berechne F für m = 2 kg und a = 3 m/s².",mode:"composition",modelSolution:"PRIVATE_R3_6N: F = 6 N."})],undefined,"cancelled");
  await turn({type:"text",text:"Gib mir eine Aufgabe"});
  const problem = activeProblemOf(flow("practice"));
  assert.ok(problem);
  step([],"Der Ansatz passt.");
  const image = {type:"image" as const,mimeType:"image/png",data:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="};
  const occurrence = activeProblemOccurrenceOf(flow("practice"));
  assert.ok(occurrence);
  await turn({type:"thinking",problemCallId:problem.toolCallId,occurrence,text:"Hier ist mein Weg: F = m · a, TWF",images:[image]});
  await turn({type:"text",text:"Stimmt das so? F = m · a",images:[image]});
  assert.match(JSON.stringify(record().messages),/image\/png/);
  assert.equal(activeProblemOf(flow("practice"))?.toolCallId,problem.toolCallId);
  await turn({type:"thinking",problemCallId:problem.toolCallId,text:"Bitte nicht lösen, nur ein Tipp. F = m / a"});
  assert.equal(activeProblemOf(flow("practice"))?.toolCallId,problem.toolCallId);
  // B: full correction uses the visible statement and learner work.
  const beforeCorrection = readFileSync(log,"utf8").length;
  step([],"Die Division ist die erste fehlerhafte Umformung.");
  await turn({type:"text",text:"Korrigiere jetzt den ganzen Versuch"});
  const correctionPrompt = readFileSync(log,"utf8").slice(beforeCorrection);
  assert.match(correctionPrompt,/Berechne F/);
  assert.ok(correctionPrompt.includes("F = m / a"));
  assert.doesNotMatch(correctionPrompt,/PRIVATE_R3_6N/);
  assert.equal(activeProblemOf(flow("practice"))?.toolCallId,problem.toolCallId);
  step([],"F = 2 kg · 3 m/s² = 6 N.");
  await turn({type:"text",text:"Löse vollständig"});
  assert.equal(activeProblemOf(flow("practice")),null);
  // C: source documents, own annotations and agreed scope survive correction.
  step([call("read",{path:source}),call("read",{path:exam}),call("read",{path:solution})],"Übersicht: A1 richtig, A2 Ansatzfehler, B1 alternativer Weg, B2 offen.");
  await turn({type:"text",text:`Bearbeiteter Bogen ${exam}. Musterlösung ${solution}. ZSF ${source}. Korrigiere bis B1. Erst Übersicht, dann Abschnitt A. Erklärungen auf Englisch.`});
  assert.match(readFileSync(toolLog,"utf8"),/konstanter Masse/);
  assert.match(readFileSync(toolLog,"utf8"),/gültiger Alternativweg/);
  assert.match(readFileSync(toolLog,"utf8"),/alternativer Ansatz zulässig/);
  // D: native probe, plan and card see the correction and source.
  const beforeTeach = readFileSync(log,"utf8").length;
  step([call("probe_done",{assessment:{strands:[{strand:"Kräfte",assessment:"A2 unsicher; A1 mit Fragezeichen, B1 gültig."}]}})],"Wir klären den Ansatz.");
  await turn({type:"text",text:"Bring mir die Lücken und alle Fragezeichen bei"});
  const handoff = readFileSync(log,"utf8").slice(beforeTeach);
  assert.match(handoff,/A2 Ansatzfehler/);
  assert.match(handoff,/round3-pruefung|round3-loesungsbogen/);
  assert.match(handoff,/round3-grundlagen/);
  assert.doesNotMatch(handoff,/PRIVATE_R3_6N/);
  step([call("plan_init",{mermaid:"graph TD\n kraft[Kraft] --> ansatz[Ansatz]"}),call("ask_user_question",{question:"Warum multiplizieren wir?"})],undefined,"cancelled");
  await turn({type:"text",text:"Beginne die Lektion"});
  const card = danglingQuestionOf(flow("teach"));
  assert.ok(card);
  step([],"Das Minus bezeichnet die Richtung.");
  await turn({type:"text",text:"Warum steht hier ein Minus?"});
  await turn({type:"text",text:"weiter"});
  assert.equal(danglingQuestionOf(flow("teach"))?.toolCallId,card.toolCallId);
  await turn({type:"answer",toolCallId:card.toolCallId,answer:{kind:"ask",questionText:"Warum multiplizieren wir?",dontKnow:false,answers:[],text:"Die Masse skaliert.",answeredAt:new Date().toISOString()}});
  assert.equal(danglingQuestionOf(flow("teach")),null);
  // E: a later grouped assignment resumes in ILM after a theory question.
  step([],"Abschnitt A erledigt. Als Nächstes folgt B.");
  await turn({type:"text",text:"Löse die Serie in Gruppen, zuerst A: A1 und A2; danach B1 und B2."});
  step([],"Der Ansatz bei A2 folgt aus F = m · a.");
  await turn({type:"text",text:"Warum gilt das bei A2?"});
  const beforeNext = readFileSync(log,"utf8").length;
  step([],"Abschnitt B ist abgeschlossen.");
  await turn({type:"text",text:"weiter"});
  assert.equal(record().hybrid?.active,"ilm");
  assert.ok(readFileSync(log,"utf8").length > beforeNext);
  // F: a changed source is read from the new reference.
  step([call("read",{path:second})],"Die neue Quelle verwendet Kapitel 3.1.");
  await turn({type:"text",text:`Verwende jetzt die ZSF ${second} und löse die Aufgabe quellengebunden.`});
  assert.match(readFileSync(toolLog,"utf8"),/positive Richtung nach oben/);
  step([],"Die Richtungsregel sollte bei mehreren Aufgaben klarer markiert werden.");
  await turn({type:"text",text:"Was sollten wir nach diesen Aufgaben an der ZSF verbessern?"});
  const configs = readFileSync(configLog,"utf8").slice(configStart);
  assert.match(configs,/TWF/);
  assert.match(configs,/Abschnitt/);
  assert.match(configs,/You write the map with .plan_init./);
  assert.match(configs,/Fundstelle und Auswirkung im geprüften Bereich/);
 } finally {
  discardChatDeliveries(id);
  rmSync(scriptStep,{force:true});
  await closeLiveAcpSession(id);
 }
});

test("ACP advertises ILM graph readers only when both settings and isolation permit them", {timeout:30000}, async () => {
 const {settingsStore} = await import("../src/store/settings.ts");
 const {refreshAntigravityCatalog} = await import("../src/server/antigravity-config.ts");
 const {chatStore} = await import("../src/store/chats.ts");
 const {graphStore} = await import("../src/store/graph.ts");
 const {handleChatInput} = await import("../src/server/chat-handler.ts");
 const {runningTurn} = await import("../src/server/turn-runs.ts");
 const {closeLiveAcpSession} = await import("../src/agent/antigravity/acp-agent.ts");
 const graphSource = chatStore.createChat("Graph source fixture");
 graphStore.appendNode({
  id:"fixture-graph-node", name:"Kraftvektor", statement:"PRIVATE_STATEMENT", aliases:[],
  createdAt:new Date().toISOString(), provenance:[{chatId:graphSource.id,messageId:"fixture-graph-message"}],
 });
 settingsStore.writeSettings({version:1,antigravity:{enabled:true}});
 await refreshAntigravityCatalog();
 const calls = [
  {name:"list_sessions", arguments:{}},
  {name:"list_propositions", arguments:{session:graphSource.id}},
 ];
 for (const [graph, graphTools, isolated] of [
  [true, true, false], [true, false, false], [false, true, false], [true, true, true],
 ]) {
  const allowed = graph && graphTools && !isolated;
  settingsStore.writeSettings({version:1,antigravity:{enabled:true},graph:{enabled:graph},agent:{graphTools:{enabled:graphTools}}});
  const chat = chatStore.createChat("ILM graph fixture", undefined, {selection:"ilm",diagnosis:"active",checks:"adaptive"}, isolated);
  chatStore.saveSettings(chat.id,{model:{provider:"antigravity",id:"fixture-model"},thinkingLevel:"off"});
  const registriesBefore = readFileSync(registryLog,"utf8").length;
  const resultsBefore = readFileSync(toolLog,"utf8").length;
  const configsBefore = readFileSync(configLog,"utf8").length;
  writeFileSync(scriptStep,JSON.stringify({calls:allowed ? calls : [],text:"Synthetische Antwort"}));
  try {
   const response = await handleChatInput(chat.id,{type:"text",text:"Hallo"});
   assert.equal(response.status,200,await response.text());
   const handle = runningTurn(chat.id);
   assert.ok(handle);
   assert.match(await new Response(handle.subscribe()).text(), /Synthetische Antwort/);
   const names: string[] = JSON.parse(readFileSync(registryLog,"utf8").slice(registriesBefore).trim());
   assert.equal(names.includes("list_sessions"), allowed);
   assert.equal(names.includes("list_propositions"), allowed);
   assert.equal(names.includes("query_sessions"), !isolated);
   assert.equal(names.includes("grep_sessions"), !isolated);
   assert.equal(names.includes("pdf"), true);
   assert.equal(names.includes("demo"), !isolated);
   assert.equal(names.includes("ask_user_question"), false);
   const config = readFileSync(configLog,"utf8").slice(configsBefore);
   assert.equal(config.includes("Coverage and current understanding"), allowed);
   assert.equal(config.includes("Evidence from saved sessions"), !isolated);
   if (allowed) {
    const results = readFileSync(toolLog,"utf8").slice(resultsBefore);
    assert.match(results,/Graph source fixture/);
    assert.match(results,/Kraftvektor/);
    assert.doesNotMatch(results,/PRIVATE_STATEMENT/);
   }
  } finally {
   rmSync(scriptStep,{force:true});
   await closeLiveAcpSession(chat.id);
  }
 }
});
