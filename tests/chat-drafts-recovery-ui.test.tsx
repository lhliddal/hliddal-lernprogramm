import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Chat } from "../components/chat.tsx";
import { chatDrafts } from "../components/chat-drafts.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import type { LhMessage } from "../src/core/index.ts";

test("reading thoughts restored by a late read reach the open field", async () => {
	const question = { type: "check", nodeId: "fixture", question: "Why?", options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes." };
	const at = (id: string, content: unknown[]) => ({ id, role: "assistant", content, stopReason: "toolUse", timestamp: 1 });
	const messages = [
		at("probe", [{ type: "toolCall", id: "done", name: "probe_done", arguments: {} }]),
		{ id: "done-result", role: "toolResult", toolCallId: "done", toolName: "probe_done", content: [{ type: "text", text: "Done" }], details: { ok: true }, isError: false, timestamp: 2 },
		at("pose", [{ type: "toolCall", id: "ask", name: "explain", arguments: { type: "check", nodeId: "node", question: "Why?", correctAnswer: "Fixture" } }]),
	] as unknown as LhMessage[];
	const values = new Map<string, string>();
	const overrides = { React, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } };
	const saved = Object.keys(overrides).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(overrides)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	let down = true;
	const fields = [["question:ask", { revision: "1".repeat(32), media: [], payload: JSON.stringify({ text: "stored thought", images: [] }) }]];
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate() {} }, <Chat chatId="late" title="Fixture" initialMessages={messages} initialConfigured />, {
			pathname: "/chat/late",
			draftFetch: async (_url, init) => init?.method === "PUT" ? new Response(null, { status: 204 })
				: down ? new Response(null, { status: 500 }) : Response.json({ fields, media: {} }),
			prepareDom(dom) {
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/late") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
				Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			},
			fetch: async input => String(input) === "/api/chats/late" ? Response.json({ id: "late", messages, turnInFlight: false }) : Response.json({ providers: [], models: [], slots: {}, threads: [], jobs: [] }),
		});
		const field = () => fixture!.document.querySelector('[data-testid="reading-thinking-field"] [data-file-path-input]');
		assert.ok(field(), "reading field is mounted");
		assert.equal(field()!.textContent, "");
		down = false;
		await act(async () => { await chatDrafts("late").load(); });
		assert.equal(field()!.textContent, "stored thought");
	} finally {
		await fixture?.close();
		for (const [key, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});
