import assert from "node:assert/strict";
import { join } from "node:path";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import type { PiEngine } from "../../src/agent/models.ts";
import { createIlmAgent } from "../../src/agent/teacher-agent.ts";
import type { ChatStore } from "../../src/core/ports.ts";
import { followUpPage, persistTurn } from "../../src/server/turn-service.ts";
import { projectPdfHistory } from "../../src/core/pdf-history.ts";
import { subjectContext } from "../../src/agent/subjects.ts";
import { jobStore } from "../../src/store/jobs.ts";

/** Script only the model's choices. The tutor renders real pages, saves the turn
 * and builds the follow-up normally. Replay the requests through each adapter. */
export async function pdfRequests() {
	const chatStore = { getChat: () => ({ messages: [] }), saveMessages() {} } as unknown as ChatStore;
	const ctx = { chatId: "fixture", chatStore, jobStore, spawn: () => assert.fail("unexpected background dispatch") };
	const path = join(import.meta.dirname, "../fixtures/sample-3page.pdf");
	const render = (pages: string) => fauxToolCall("pdf", { path, action: "render", pages, dpi: 72 }, { id: "call_" + pages });
	const extract = fauxToolCall("pdf", { path, action: "extract", pages: "2" }, { id: "call_text" });
	const faux = createFauxCore({ models: [{ id: "vision", input: ["text", "image"], inputLimits: { images: { maxPerRequest: 3 } } }] });
	const requests: TranscriptContext[] = [];
	const engine: PiEngine = {
		model: faux.getModel(),
		streamFn(model, context, options) {
			requests.push(context);
			return faux.streamSimple(model, context, options);
		},
	};
	faux.setResponses([
		fauxAssistantMessage([render("1-2"), render("2-3"), extract], { stopReason: "toolUse" }),
		fauxAssistantMessage("Compared"),
		fauxAssistantMessage([render("2")], { stopReason: "toolUse" }),
		fauxAssistantMessage("Rechecked"),
		fauxAssistantMessage("Explained"),
	]);
	const agent = createIlmAgent(ctx, { engine });
	await agent.prompt("Compare");
	const messages = persistTurn(chatStore, ctx.chatId, 0, agent.state.messages.filter(m => m.role !== "system"), false);
	assert.equal(followUpPage(ctx.chatId, messages, engine.model), undefined);
	const second = createIlmAgent(ctx, { engine, messages });
	await second.prompt("Recheck");
	const saved = [...messages, ...persistTurn(chatStore, ctx.chatId, messages.length, second.state.messages.filter(m => m.role !== "system"), false)];
	const pdfFocus = followUpPage(ctx.chatId, saved, engine.model);
	assert.equal(pdfFocus?.page, 2);
	assert.ok(pdfFocus);
	assert.equal(followUpPage(ctx.chatId, saved, { ...engine.model, id: "another" }), undefined);
	assert.ok(!JSON.stringify(saved).includes(pdfFocus.image.data));
	const stale = projectPdfHistory(saved, new Map([[pdfFocus.id, path]]), pdfFocus);
	assert.ok(!JSON.stringify(stale).includes(pdfFocus.image.data));
	assert.match(JSON.stringify(stale), /edition changed/);
	const { staleBriefs } = await subjectContext(undefined, saved);
	await createIlmAgent(ctx, { engine, messages: saved, pdfFocus, staleBriefs }).prompt("Why?");
	assert.equal(requests.length, 5);
	return [requests[1]!, requests[2]!, requests[3]!, requests[4]!] as const;
}

export async function checkPdfHttp(engine: PiEngine, contexts: readonly TranscriptContext[], model = engine.model.id) {
	const bodies: string[] = [];
	for (const context of contexts) {
		await engine.streamFn(engine.model, context, {
			fetch: async (input, init) => {
				bodies.push(await new Request(input, init).text());
				return new Response('{"error":{"message":"fixture stop"}}', { status: 400, headers: { "content-type": "application/json" } });
			},
		}).result();
	}
	for (const body of bodies) assert.equal(JSON.parse(body).model, model);
	checkPdfContent(contexts[0]!, bodies);
}

export function checkPdfContent(active: TranscriptContext, bodies: string[]) {
	const pages = active.messages.flatMap(m => m.role === "toolResult" ? m.content.filter(b => b.type === "image") : []);
	assert.equal(new Set(pages.map(page => page.data)).size, 3);
	assert.deepEqual(bodies.map(body => body.match(/"type"\s*:\s*"(input_image|image_url|image)"/g)?.length ?? 0), [3, 0, 1, 1]);
	for (const [turn, body] of bodies.entries()) {
		if (turn < 2) assert.ok(body.includes("force equals mass times acceleration"));
		for (const [page, image] of pages.entries()) {
			const expected = turn === 0 || (turn >= 2 && page === 1);
			assert.equal(body.split(image.data).length - 1, Number(expected), `request ${turn + 1}, page ${page + 1}`);
		}
	}
}
