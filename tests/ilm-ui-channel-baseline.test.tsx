import React, { act } from "react";
import test from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { writingField } from "../components/writing-focus.ts";
import { Chat } from "../components/chat.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import type { LhMessage } from "../src/core/native-messages.ts";

(globalThis as Record<string, unknown>).React = React;
const pose = { ...fauxAssistantMessage([fauxToolCall("problem", { statement: "Find force", modelSolution: "PRIVATE" }, { id: "p1" })], { stopReason: "toolUse" }), id: "pose" };
const ack = { id: "ack", role: "toolResult", toolCallId: "p1", toolName: "problem", content: [{ type: "text", text: "posed" }], details: null, isError: false, timestamp: 1 } as LhMessage;
async function fixture(messages: LhMessage[], active: "practice" | "ilm" | "teach" = "practice", isolated = false, kind: "teach" | "practice" = "teach", pendingSave?: Promise<Response>, recovery?: { draftFetch: typeof fetch; initialPrompt?: string }) {
  const requests: {url: string; body: unknown}[] = [];
  const f = await mountPluginChrome({ activate() {} }, <Chat kind={kind} initialLearningIsolated={isolated} chatId="fixture" title="Fixture" initialConfigured initialPrompt={recovery?.initialPrompt} initialMessages={messages} initialHybrid={{ selection: "auto", diagnosis: "active", checks: "adaptive", active, ownership: Object.fromEntries(messages.map(m => [m.id, {owner:"practice" as const}])) }} />, {
    pathname: "/chat/fixture",
    draftFetch: recovery?.draftFetch,
    prepareDom(dom) {
      const old = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
      Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: class { observe() {} unobserve() {} disconnect() {} } });
      Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/fixture") });
      Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
      Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
      return () => { if (old) Object.defineProperty(globalThis, "ResizeObserver", old); else Reflect.deleteProperty(globalThis, "ResizeObserver"); };
    },
    fetch: async (input, init) => {
      const url = String(input);
      if (init?.method === "POST") { requests.push({url, body: JSON.parse(String(init.body))}); return Response.json({ok:true}); }
      if (url === "/api/subjects") return Response.json([{id:"mech",title:"Mechanik",semester:"HS 26",sources:[{label:"Dynamics",available:true}]}]);
      if (url.endsWith("/hybrid") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        requests.push({url, body});
        return pendingSave ?? Response.json({hybrid:body});
      }
      if (url === "/api/settings") return Response.json({settings:{graph:{enabled:true}}});
      if (url === "/api/models") return Response.json({providers:[{id:"fixture",keyPresent:true}], models:[], slots:{}});
      if (url === "/api/chats/fixture") return Response.json({ id:"fixture", messages, coverage:{uncoveredTokens:45,uncoveredCount:1,running:false}, hybrid: {selection:"auto", diagnosis:"active", checks:"adaptive", active, ownership: Object.fromEntries(messages.map(m => [m.id, {owner:"practice"}]))} });
      if (url.includes("/side-chats")) return Response.json({threads:[]});
      if (url.includes("/jobs")) return Response.json({jobs:[],turnInFlight:false});
      return Response.json({});
    },
  });
  return { ...f, requests, async adopt(mode: typeof active, history = messages) {
    active = mode;
    messages = history;
    await f.notify("record-changed", {chatId:"fixture"});
  } };
}
test("reopening a legacy link restores the current draft and waits before sending the queue", async () => {
  const saved = (text: string, data?: unknown) => ({revision:"a".repeat(32),payload:JSON.stringify({text,images:[],data}), media:[]});
  const f = await fixture([], "ilm", false, "teach", undefined, {
    initialPrompt: "Veralteter Link",
    draftFetch: async (_input, init) => init?.method === "PUT" ? new Response(null, {status:204}) : Response.json({
      fields: [["composer", saved("Meine neue Frage")], ["queue", saved("", {inputs:[{type:"text",text:"Wartende Frage"}]})]], media:{},
    }),
  });
  try {
    const list = f.document.querySelector('[data-testid="follow-ups"]')!;
    assert.match(list.textContent!, /Warteschlange pausiert/);
    assert.match(list.textContent!, /Wartende Frage/);
    const field = f.document.querySelector('[data-testid="composer"] [data-file-path-input]')!;
    assert.equal(field.textContent, "Meine neue Frage");
    assert.equal(f.requests.length, 0);
    await f.click([...list.querySelectorAll("button")].find(b => b.textContent === "Fortsetzen")!);
    assert.deepEqual(f.requests.map(r => (r.body as {input:unknown}).input), [{type:"text",text:"Wartende Frage"}]);
    assert.equal(field.textContent, "Meine neue Frage");
  } finally { await f.close(); }
});
test("subject selection uses the hybrid preference without sending a learner message", async () => {
  const f = await fixture([], "ilm");
  try {
    const select = f.document.querySelector<HTMLSelectElement>('select[aria-label="Fach"]')!;
    assert.equal(select.value, "");
    await act(async () => {
      select.options[1]!.selected = true;
      select.dispatchEvent(new f.document.defaultView!.Event("change", { bubbles: true }));
    });
    assert.equal(select.value, "mech");
    assert.equal(select.title, "Mechanik");
    await f.click([...f.document.querySelectorAll("button")].find(b => b.textContent?.startsWith("Hilfsmittel (1)"))!);
    assert.match(f.document.querySelector('[role="dialog"]')?.textContent ?? "", /✓ Dynamics/);
    assert.deepEqual(f.requests.map(r => r.url), ["/api/chats/fixture/hybrid"]);
  } finally { await f.close(); }
});

test("native practice dock owns the input while a problem is open", async () => {
  const f = await fixture([pose, ack]);
  try {
    assert.ok(f.document.querySelector('[data-testid="practice-thinking-field"]'));
    assert.equal(f.document.querySelector('[data-attachment-composer] [data-testid="next-problem-button"]'), null);
    assert.doesNotMatch(f.document.body.textContent ?? "", /PRIVATE/);
    assert.ok(f.document.querySelector('[data-attachment-composer]'));
  } finally { await f.close(); }
});
test("Enter outside a draft sends the text instead of advancing the exercise", async () => {
  const conclude = { ...fauxAssistantMessage([fauxToolCall("conclude", {outcome:"movedOn"}, {id:"c1"})], {stopReason:"toolUse"}), id:"conclude" };
  const concluded = { ...ack, id:"done", toolCallId:"c1", toolName:"conclude", details:{outcome:"movedOn",problemCallId:"p1"} } as LhMessage;
  const f = await fixture([pose, ack, conclude, concluded]);
  try {
    const field = f.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
    await act(async () => {
      field.replaceChildren(document.createTextNode("Warum gilt das?"));
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await act(async () => { f.document.body.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })); });
    const inputs = f.requests.map(r => (r.body as {input?: {type:string}}).input).filter(i => i && i.type !== "continue");
    assert.deepEqual(inputs, [{ type: "text", text: "Warum gilt das?" }]);
  } finally { await f.close(); }
});

for (const accepted of [true, false]) test(`Enter during subject save holds the draft until ${accepted ? "confirmation" : "refusal"}`, async () => {
  let resolve!: (response: Response) => void;
  const save = new Promise<Response>(done => { resolve = done; });
  const f = await fixture([], "ilm", false, "teach", save);
  try {
    const select = f.document.querySelector<HTMLSelectElement>('select[aria-label="Fach"]')!;
    const field = f.document.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
    await act(async () => {
      select.options[1]!.selected = true;
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
      field.replaceChildren(document.createTextNode("F = ma"));
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await act(async () => { field.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })); });
    assert.deepEqual(f.requests.map(r => r.url), ["/api/chats/fixture/hybrid"]);
    await act(async () => resolve(Response.json({ hybrid: f.requests[0]!.body }, { status: accepted ? 200 : 409 })));
    assert.equal(f.requests.filter(r => r.url === "/api/chat").length, accepted ? 1 : 0);
    if (!accepted) {
      assert.equal(field.textContent, "F = ma");
      assert.match(f.document.body.textContent!, /konnte nicht gespeichert werden/);
    }
  } finally { await f.close(); }
});

test("practice pause exposes next through the actual button", async () => {
  const conclude = { ...fauxAssistantMessage([fauxToolCall("conclude", {outcome:"movedOn"}, {id:"c1"})], {stopReason:"toolUse"}), id:"conclude" };
  const concluded = { ...ack, id:"done", toolCallId:"c1", toolName:"conclude", details:{outcome:"movedOn",problemCallId:"p1"} } as LhMessage;
  const f = await fixture([pose, ack, conclude, concluded]);
  try {
    const next = f.document.querySelector<HTMLElement>('[data-testid="next-problem-button"]');
    assert.ok(next);
    await act(async () => { next.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    assert.ok(f.requests.some(r => r.url === "/api/chat" && (r.body as {input?: {type?:string}}).input?.type === "next"));
  } finally { await f.close(); }
});
test("open practice allows a side question and returning to the same dock", async () => {
  const f = await fixture([pose, ack]);
  try {
    const button = (label: string) => Array.from(f.document.querySelectorAll("button")).find(b => b.textContent === label)!;
    await f.click(button("Zwischenfrage stellen"));
    assert.ok(f.document.querySelector('[data-attachment-composer] [data-file-path-input]'));
    assert.ok(f.document.querySelector('[data-testid="practice-thinking-field"]')?.closest("[hidden]"));
    await f.click(button("Zur Lernkarte"));
    assert.equal(f.document.querySelector('[data-testid="practice-thinking-field"]')?.closest("[hidden]"), null);
    assert.equal(f.requests.length, 0);
  } finally { await f.close(); }
});
test("resuming a paused practice sends the native resume request", async () => {
  const f = await fixture([pose, ack], "ilm");
  try {
    const button = Array.from(f.document.querySelectorAll("button")).find(b => b.textContent === "Lernvorgang fortsetzen");
    assert.ok(button);
    await f.click(button);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    assert.ok(f.requests.some(r => r.url === "/api/chat" && (r.body as {input?: {type?: string; text?: string}}).input?.type === "text" && (r.body as {input?: {text?: string}}).input?.text === "Lernkarte fortsetzen"));
  } finally { await f.close(); }
});
test("side question uses text input without submitting the practice attempt", async () => {
  const f = await fixture([pose, ack]);
  try {
    const button = Array.from(f.document.querySelectorAll("button")).find(b => b.textContent === "Zwischenfrage stellen");
    assert.ok(button);
    await f.click(button);
    const field = Array.from(f.document.querySelectorAll<HTMLElement>('[data-attachment-composer] [data-file-path-input]')).find(el => !el.closest("[hidden]"));
    assert.ok(field);
    assert.equal(writingField(f.document.body), field);
    await act(async () => {
      field.replaceChildren(document.createTextNode("Warum gilt das?"));
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    const form = field.closest("form");
    assert.ok(form);
    await act(async () => { form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    assert.ok(f.requests.some(r => r.url === "/api/chat" && (r.body as {input?: {type?: string; text?: string; learningInterruption?: boolean}}).input?.type === "text" && (r.body as {input?: {text?: string}}).input?.text === "Warum gilt das?" && (r.body as {input?: {learningInterruption?: boolean}}).input?.learningInterruption === true), JSON.stringify(f.requests));
    assert.ok(!f.requests.some(r => (r.body as {input?: {type?: string}}).input?.type === "thinking"));
  } finally { await f.close(); }
});
test("next remains available after reveal switches to ILM", async () => {
  const conclude = { ...fauxAssistantMessage([fauxToolCall("conclude", {outcome:"movedOn"}, {id:"c1"})], {stopReason:"toolUse"}), id:"conclude" };
  const concluded = { ...ack, id:"done", toolCallId:"c1", toolName:"conclude", details:{outcome:"movedOn",problemCallId:"p1"} } as LhMessage;
  const f = await fixture([pose, ack, conclude, concluded], "ilm");
  try {
    const next = f.document.querySelector<HTMLElement>('[data-testid="next-problem-button"]');
    assert.ok(next);
    await act(async () => { next.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    assert.ok(f.requests.some(r => r.url === "/api/chat" && (r.body as {input?: {type?: string}}).input?.type === "next"));
  } finally { await f.close(); }
});

test("practice text and image survive an ILM interruption only for the same attempt", async () => {
  const f = await fixture([pose, ack]);
  try {
    const field = () => f.document.querySelector<HTMLElement>('[data-testid="practice-thinking-field"] [data-file-path-input]');
    const image = () => f.document.querySelector('[data-testid="practice-thinking-field"] img');
    const edit = field()!;
    const paste = new window.Event("paste", { bubbles: true, cancelable: true });
    const file = new File([Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7","base64")], "force.gif", {type:"image/gif"});
    Object.defineProperty(paste, "clipboardData", { value: { files: [file], items: [], getData: () => "" } });
    await act(async () => {
      edit.replaceChildren(document.createTextNode("F = m · a"));
      edit.dispatchEvent(new window.Event("input", { bubbles: true }));
      edit.dispatchEvent(paste);
    });
    assert.ok(image());
    await f.adopt("ilm");
    assert.equal(field(), null);
    await f.adopt("practice");
    assert.equal(field()?.textContent, "F = m · a");
    assert.ok(image());
    const next = { ...fauxAssistantMessage([fauxToolCall("problem", {statement:"Next",modelSolution:"PRIVATE2"}, {id:"p2"})], {stopReason:"toolUse"}), id:"pose2" };
    await f.adopt("practice", [next, {...ack, id:"ack2", toolCallId:"p2"} as LhMessage]);
    assert.equal(field()?.textContent, "");
    assert.equal(image(), null);
  } finally { await f.close(); }
});

test("Teach and ILM show graph coverage, only Teach shows its teaching phase", async () => {
  for (const active of ["ilm", "practice", "teach"] as const) {
    const f = await fixture([], active, false, "practice");
    try {
      assert.equal(!!f.document.querySelector('[data-testid="coverage-ring"]'), active !== "practice");
      const phase = f.document.querySelector('[data-testid="phase-chip"]');
      assert.equal(phase?.getAttribute("data-phase"), active === "teach" ? "probe" : undefined);
      const mode = [...f.document.querySelectorAll('button[aria-haspopup="dialog"]')].find(b => b.textContent?.startsWith("Auto"));
      assert.ok(mode?.textContent?.includes(`Auto · ${active === "teach" ? "Lernen" : active === "practice" ? "Üben" : "ILM"}`));
    } finally { await f.close(); }
  }
});

test("an isolated ILM chat hides coverage even when graph settings are enabled", async () => {
  const f = await fixture([], "ilm", true);
  try { assert.equal(f.document.querySelector('[data-testid="coverage-ring"]'), null); }
  finally { await f.close(); }
});

test("a paused practice card does not block the ordinary ILM composer", async () => {
  const f = await fixture([pose, ack], "ilm");
  try {
    const field = f.document.querySelector<HTMLElement>('[data-attachment-composer] [data-file-path-input]')!;
    await act(async () => {
      field.replaceChildren(document.createTextNode("Warum gilt das?"));
      field.dispatchEvent(new window.Event("input", { bubbles:true }));
    });
    await act(async () => { field.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles:true, cancelable:true })); });
    const request = f.requests.find(r => r.url === "/api/chat")?.body as {input?: unknown};
    assert.deepEqual(request?.input, {type:"text",text:"Warum gilt das?"});
  } finally { await f.close(); }
});

test("TWF applies to the submitted chat text and only a pinned selection survives acceptance", async () => {
  for (const pinned of [false, true]) {
    const f = await fixture([], "ilm");
    try {
      const button = f.document.querySelector<HTMLButtonElement>('button[aria-label="TWF"]')!;
      const field = f.document.querySelector<HTMLElement>('[data-attachment-composer] [data-file-path-input]')!;
      await act(async () => {
        field.replaceChildren(document.createTextNode("F = ma"));
        field.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
      let focused = false;
      field.focus = () => { focused = true; };
      await f.click(button);
      assert.ok(focused);
      if (pinned) {
        focused = false;
        await f.click(f.document.querySelector<HTMLButtonElement>('button[aria-label="TWF für diesen Chat fixieren"]')!);
        assert.ok(focused);
      }
      await act(async () => field.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      const request = f.requests.find(r => r.url === "/api/chat");
      assert.equal((request?.body as {input: {text: string}})?.input.text, "TWF\nF = ma");
      assert.equal(button.getAttribute("aria-pressed"), String(pinned));
    } finally { await f.close(); }
  }
});
