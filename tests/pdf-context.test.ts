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

test("direct PDF images reach the active model across a steer, but never the replay stream or later requests", async () => {
	const faux = createFauxCore({ models: [{ id: "vision", input: ["text", "image"], inputLimits: { images: { maxPerRequest: 2 } } }] });
	const engine = { model: faux.getModel(), streamFn: faux.streamSimple };
	const path = join(import.meta.dirname, "fixtures/sample-3page.pdf");
	const store = { getChat: () => ({ messages: [] }), saveMessages() {} } as unknown as ChatStore;
	const ctx = { chatId: "fixture", chatStore: store, jobStore, spawn: () => assert.fail("unexpected background dispatch") };
	const requests: Message[][] = [];
	const reply = ({ messages }: { messages: Message[] }) => {
		requests.push(messages);
		return fauxAssistantMessage("Compared");
	};
	const page = (pages: string) => fauxToolCall("pdf", { path, action: "render", pages, dpi: 72 }, { id: "p" + pages });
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
	assert.match(JSON.stringify(limited[0]?.content), /images of this result omitted/);
	const results = saved.filter(m => m.role === "toolResult");
	assert.equal(results.length, 3);
	assert.ok(results.every(m => isPdfAccess(m.details) && m.content.every(block => block.type === "text")));
	assert.ok(needsContinuation(saved.slice(0, saved.indexOf(results[1]!) + 1)), "an interrupted direct read can resume");
	const staleBriefs = new Map([[results[0]!.id, path]]);
	await createIlmAgent(ctx, { engine, messages: saved, staleBriefs }).prompt("Next");
	const replay = requests[2]!.filter(m => m.role === "toolResult");
	assert.match(JSON.stringify(replay[0]?.content), /edition changed/);
	assert.match(JSON.stringify(replay[1]?.content), /images of this result omitted/);
	assert.doesNotMatch(JSON.stringify(saved), /edition changed/);
});
