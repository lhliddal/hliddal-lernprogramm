import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type Message } from "@earendil-works/pi-ai";
import { createIlmAgent } from "../src/agent/teacher-agent.ts";
import { jobStore } from "../src/store/jobs.ts";
import { buildSubagentSteer, isPdfAccess } from "../src/core/contracts/jobs.ts";
import { needsContinuation, type LhMessage } from "../src/core/native-messages.ts";
import type { ChatStore } from "../src/core/ports.ts";
import { runPiTurn } from "../src/server/pi/ui-stream.ts";
import { persistTurn } from "../src/server/turn-service.ts";

const path = join(import.meta.dirname, "fixtures/sample-3page.pdf");
const store = { getChat: () => ({ messages: [] }), saveMessages() {} } as unknown as ChatStore;
const ctx = { chatId: "fixture", chatStore: store, jobStore, spawn: () => assert.fail("unexpected background dispatch") };
const page = (pages: string) => fauxToolCall("pdf", { path, action: "render", pages, dpi: 72 }, { id: "p" + pages });

test("direct PDF images reach the active model across a steer, but never the replay stream or later requests", async () => {
	const faux = createFauxCore({ models: [{ id: "vision", input: ["text", "image"], inputLimits: { images: { maxPerRequest: 2 } } }] });
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	const requests: Message[][] = [];
	const reply = ({ messages }: { messages: Message[] }) => {
		requests.push(messages);
		return fauxAssistantMessage("Compared");
	};
	faux.setResponses([
		fauxAssistantMessage([page("1"), page("2")], { stopReason: "toolUse" }),
		({ messages }) => {
			requests.push(messages);
			return fauxAssistantMessage([page("3")], { stopReason: "toolUse" });
		},
		reply, reply,
	]);
	const user = { role: "user", content: "Compare", timestamp: 1 } as const;
	const agent = createIlmAgent(ctx, { engine, messages: [user] });
	agent.subscribe(event => {
		if (event.type === "tool_execution_end" && event.toolCallId === "p2") {
			agent.steer(buildSubagentSteer({ kind: "research", id: "r", toolCallId: "r" }, { brief: "Concurrent research", sources: [] }));
		}
	});
	let saved: LhMessage[] = [];
	const run = runPiTurn({ agent, onFinish: (messages, aborted) => { saved = persistTurn(store, "fixture", 0, messages, aborted); } });
	const wire = await new Response(run.subscribe()).text();
	assert.doesNotMatch(wire, /"type":"image"/);
	const live = requests[0]!.filter(m => m.role === "toolResult");
	assert.equal(live.length, 2);
	assert.ok(live.every(m => m.content.some(block => block.type === "image")));
	assert.match(JSON.stringify(requests[0]), /Concurrent research/);
	const limited = requests[1]!.filter(m => m.role === "toolResult");
	assert.deepEqual(limited.filter(m => m.content.some(block => block.type === "image")).map(m => m.toolCallId), ["p2", "p3"]);
	assert.match(JSON.stringify(limited[0]?.content), /Images deferred for pages 1/);
	const results = saved.filter(m => m.role === "toolResult");
	assert.equal(results.length, 3);
	assert.ok(results.every(m => isPdfAccess(m.details) && m.content.every(block => block.type === "text")));
	assert.ok(results.every(m => isPdfAccess(m.details) && m.details.coverage.visual.length === 1), "previously delivered images remain recorded");
	assert.ok(needsContinuation(saved.slice(0, saved.indexOf(results[1]!) + 1)), "an interrupted direct read can resume");
	const staleBriefs = new Map([[results[0]!.id, path]]);
	await createIlmAgent(ctx, { engine, messages: saved, staleBriefs }).prompt("Next");
	const replay = requests[2]!.filter(m => m.role === "toolResult");
	assert.match(JSON.stringify(replay[0]?.content), /edition changed/);
	assert.match(JSON.stringify(replay[1]?.content), /images of this result omitted/);
	assert.doesNotMatch(JSON.stringify(saved), /edition changed/);
});

test("own images, parallel PDF calls and last-minute steers share the provider limit", async () => {
	const image = { type: "image", mimeType: "image/png", data: "AAAA" } as const;
	for (const scenario of ["two pages", "parallel", "full", "late steer"]) {
		const faux = createFauxCore({ models: [{ id: "vision", input: ["text", "image"], inputLimits: { images: { maxPerRequest: 2 } } }] });
		const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
		let request: Message[] = [];
		faux.setResponses([
			fauxAssistantMessage(scenario === "parallel" ? [page("1"), page("2")] : [page("1-2")], { stopReason: "toolUse" }),
			({ messages }) => { request = messages; return fauxAssistantMessage("Compared"); },
		]);
		const agent = createIlmAgent(ctx, { engine });
		if (scenario === "late steer") agent.subscribe(event => {
			if (event.type === "tool_execution_end") agent.steer({ role: "user", content: [image], timestamp: 2 });
		});
		await agent.prompt("Compare", scenario === "full" ? [image, image] : [image]);
		const sent = request.flatMap(m => (m.role === "toolResult" || m.role === "user") && Array.isArray(m.content)
			? m.content.filter(block => block.type === "image") : []);
		assert.equal(sent.length, 2, scenario);
		const saved = persistTurn(store, "fixture", 0, agent.state.messages.filter(m => m.role !== "system"), false);
		const receipts = saved.flatMap(m => m.role === "toolResult" && isPdfAccess(m.details) ? [m.details.coverage] : []);
		assert.equal(receipts.flatMap(c => c.visual).length, sent.filter(block => block.data !== image.data).length, scenario);
		assert.deepEqual(receipts.flatMap(c => [...c.visual, ...c.deferred ?? []]).sort(), [1, 2], scenario);
		assert.match(JSON.stringify(request), scenario === "full" ? /Retrying pdf cannot add/ : /deferred|omitted/, scenario);
	}
});

test("duplicate reads reuse exact text and pixels; only completed large reads become stable page references", async () => {
	const faux = createFauxCore({ models: [{ id: "vision", input: ["text", "image"] }] });
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	const call = page("1");
	const body = "Original page text ".repeat(200);
	const result = {
		role: "toolResult" as const, toolName: "pdf", toolCallId: call.id, isError: false, timestamp: 2,
		content: [{ type: "text" as const, text: body }, { type: "image" as const, data: "AAAA", mimeType: "image/png" }],
		details: { path, edition: "stamp", action: "extract", pagesRead: [1], pagesConsulted: [1],
			coverage: { total: 3, text: [1], visual: [1], partial: [], typst: [], noText: [2], missingVisual: [], deferred: [2] } },
	};
	const requests: Message[][] = [];
	faux.setResponses([0, 1, 2].map(() => ({ messages }) => { requests.push(messages); return fauxAssistantMessage("Analysis"); }));
	const agent = createIlmAgent(ctx, { engine, messages: [
		{ role: "user", content: "Compare", timestamp: 1 },
		fauxAssistantMessage([call, { ...call, id: "copy" }], { stopReason: "toolUse" }),
		result, { ...result, toolCallId: "copy" },
	] });
	await agent.continue();
	const live = requests[0]!.filter(m => m.role === "toolResult").flatMap(m => m.content);
	assert.equal(live.filter(b => b.type === "image").length, 1);
	assert.equal(live.filter(b => b.type === "text" && b.text === body).length, 1);
	const saved = persistTurn(store, "fixture", 0, agent.state.messages.filter(m => m.role !== "system"), false);
	await createIlmAgent(ctx, { engine, messages: saved }).prompt("Next");
	await createIlmAgent(ctx, { engine, messages: saved.slice(0, -1) }).continue();
	const prior = JSON.stringify(requests[1]!.filter(m => m.role === "toolResult").map(m => m.content));
	assert.match(prior, /stamp.*pages 1.*no text: 2.*images deferred: 2/);
	assert.doesNotMatch(prior, /Original page text/);
	assert.match(JSON.stringify(requests[2]), /Original page text/, "resume keeps unfinished evidence");
});

test("overlapping renders share slots without hiding different crops or dropping a new page", async () => {
	const faux = createFauxCore({ models: [{ id: "vision", input: ["text", "image"], inputLimits: { images: { maxPerRequest: 3 } } }] });
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	const requests: Message[][] = [];
	const crop = fauxToolCall("pdf", { path, action: "render", pages: "2", crop: { x: 0, y: 0, width: 0.6, height: 0.5 } }, { id: "zoom" });
	faux.setResponses([
		fauxAssistantMessage([page("1-2"), page("2-3")], { stopReason: "toolUse" }),
		({ messages }) => { requests.push(messages); return fauxAssistantMessage([crop], { stopReason: "toolUse" }); },
		({ messages }) => { requests.push(messages); return fauxAssistantMessage("Checked"); },
	]);
	await createIlmAgent(ctx, { engine }).prompt("Compare");
	const images = requests.map(request => request.filter(m => m.role === "toolResult").map(m => m.content.filter(x => x.type === "image")));
	assert.deepEqual(images[0]!.map(list => list.length), [2, 1]);
	assert.deepEqual(images[1]!.map(list => list.length), [1, 1, 1]);
	assert.notEqual(images[1]![0]![0]!.data, images[1]![2]![0]!.data);
	assert.match(JSON.stringify(requests[1]!.find(m => m.role === "toolResult")!.content), /deferred for pages 1/);
});

test("the base64 budget protects learner images and reports only PDF pages that still fit", async () => {
	const { fitPdfInputs } = await import("../src/core/pdf-history.ts");
	const { trimChatGPTImagesToBudget } = await import("../src/agent/chatgpt-stream.ts");
	const details = { path, edition: "stamp", action: "render", pagesRead: [1, 2], pagesConsulted: [1, 2],
		coverage: { total: 3, text: [], visual: [1, 2], partial: [], typst: [], missingVisual: [] } };
	const image = (data: string) => ({ type: "image" as const, mimeType: "image/png", data });
	const request: Message[] = [
		{ role: "user", content: [image("AAAA")], timestamp: 0 },
		{ role: "toolResult", toolName: "pdf", toolCallId: "pdf", isError: false, timestamp: 1, details,
			content: [image("BBBB"), image("CCCC")] },
	];
	const delivered = new WeakMap<object, Set<number>>();
	fitPdfInputs(request, 3, delivered, 8);
	assert.equal(trimChatGPTImagesToBudget(request, 8), request);
	assert.deepEqual(delivered.get(details), new Set([1]));
	assert.match(JSON.stringify(request), /deferred for pages 2/);
});

test("the model image budget counts distinct visual patches and preserves the exact continuation", async () => {
	const { fitPdfInputs } = await import("../src/core/pdf-history.ts");
	const model = createFauxCore({ models: [{ id: "claude-opus-5-6", contextWindow: 8192 }] }).getModel();
	const image = { type: "image" as const, mimeType: "image/png",
		data: Buffer.from("89504e470d0a1a0a0000000d4948445200000587000007d0", "hex").toString("base64") };
	const details = { path, edition: "stamp", action: "render", pagesRead: [1, 2], pagesConsulted: [1, 2],
		coverage: { total: 3, text: [], visual: [1, 2], partial: [], typst: [], missingVisual: [] } };
	const request: Message[] = [{ role: "toolResult", toolName: "pdf", toolCallId: "pdf", isError: false, timestamp: 1, details,
		content: [image, image] }];
	const delivered = new WeakMap<object, Set<number>>();
	fitPdfInputs(request, 3, delivered, Infinity, model);
	assert.deepEqual(delivered.get(details), new Set([1]));
	assert.match(JSON.stringify(request), /deferred for pages 2/);
});
