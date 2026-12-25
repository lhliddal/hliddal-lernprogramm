import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { type Api, type Model, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { compactionCutIndex, compactionModel, estimateImageTokens, estimateContextTokens, estimateMessageTokens, estimateTokens, newCompactionMarker } from "../src/core/compaction.ts";
import { toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { KEEP_RECENT_TOKENS } from "../src/core/index.ts";
import { SIDE_CONTEXT_BUDGET_ERROR, sideContextWindow } from "../src/server/side-context-budget.ts";

const model = { provider: "chatgpt", api: "openai-responses", id: "reasoning-fixture" } as Model<Api>;
const signed = (id: string, output = 8_000): LhMessage => ({
	id,
	role: "assistant",
	provider: model.provider,
	api: model.api,
	model: model.id,
	content: [
		{ type: "thinking", thinking: "", thinkingSignature: "opaque-a" },
		{ type: "thinking", thinking: "", thinkingSignature: "opaque-b" },
		{ type: "text", text: "answer" },
	],
	stopReason: "stop",
	usage: { input: 900_000, output, cacheRead: 0, cacheWrite: 0, totalTokens: 900_000 + output },
	timestamp: 1,
}) as LhMessage;

describe("reasoning-aware compaction estimates", () => {
	it("sizes delivered images independently of the optional reasoning estimate", () => {
		const header = Buffer.from("89504e470d0a1a0a0000000d4948445200000587000007d0", "hex"); // 1415 × 2000
		const image = { type: "image", data: header.toString("base64"), mimeType: "image/png" } as const;
		const user = { role: "user" as const, content: [image], timestamp: 0 };
		const opus = compactionModel({ ...model, id: "opus", provider: "claude-code" });
		assert.equal(estimateContextTokens([user], opus).tokens, 3672);
		assert.equal(estimateImageTokens(image, { id: "gpt-5.5" }), 3402);
		assert.equal(estimateImageTokens(image, { id: "auto" }), 1200);
		assert.equal(estimateImageTokens({ ...image, data: "broken" }, opus), 1200);
		assert.equal(estimateMessageTokens(signed("signed"), compactionModel(model)), 2);
	});

	it("charges output once per replayable signed response, never input or total usage", () => {
		const message = signed("signed");
		const original = JSON.stringify(message);
		assert.equal(estimateMessageTokens(message, model), 8_000);
		assert.equal(estimateMessageTokens(message), 2, "without request identity, keep the text heuristic");
		assert.equal(JSON.stringify(message), original, "estimation preserves signatures and history");
	});

	it("does not let a smaller output reading reduce the readable-content estimate", () => {
		const message = signed("readable", 1);
		assert.equal(estimateMessageTokens(message, model), 2);
	});

	it("keeps existing estimates for foreign models, providers, APIs, and unsigned responses", () => {
		const message = signed("signed");
		for (const target of [
			{ ...model, id: "another-model" },
			{ ...model, provider: "openai" },
			{ ...model, api: "openai-completions" },
		]) {
			assert.equal(estimateMessageTokens(message, target), 2);
		}
		const unsigned = { ...message, content: [{ type: "text", text: "answer" }] } as LhMessage;
		assert.equal(estimateMessageTokens(unsigned, model), 2);
		const otherApi = { ...message, api: "anthropic-messages" } as LhMessage;
		assert.equal(estimateMessageTokens(otherApi, { ...model, api: "anthropic-messages" }), 2);
	});

	it("does not use missing, invalid, aborted, or errored output readings", () => {
		for (const output of [undefined, 0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "8000"]) {
			const message = { ...signed("invalid"), usage: { output } } as unknown as LhMessage;
			assert.equal(estimateMessageTokens(message, model), 2);
		}
		for (const stopReason of ["error", "aborted"]) {
			assert.equal(estimateMessageTokens({ ...signed(stopReason), stopReason } as LhMessage, model), 2);
		}
	});

	it("advances the cut for reasoning-heavy history and preserves a pending question", () => {
		const pending = {
			...signed("pending", 10_000),
			stopReason: "toolUse",
			content: [
				{ type: "thinking", thinking: "", thinkingSignature: "opaque-pending" },
				{ type: "toolCall", id: "question", name: "quiz", arguments: { question: "Q?" } },
			],
		} as LhMessage;
		const messages = [signed("old-1", 10_000), signed("old-2", 10_000), pending];
		assert.equal(compactionCutIndex(messages), 0, "the old heuristic cannot see the reasoning");
		const cut = compactionCutIndex(messages, 20_000, model);
		assert.equal(cut, 1);
		assert.equal(estimateTokens(messages.slice(cut), model), 20_000);
		assert.equal(messages.at(-1), pending);
		const marker = newCompactionMarker("Earlier work", {
			firstKeptMessageId: messages[cut]!.id,
			tokensBefore: 150_000,
			at: "fixture",
		});
		const projected = toLlmMessages([...messages, marker]);
		assert.ok(projected.some((m) => m.role === "assistant" && m.content.some((b) => b.type === "toolCall" && b.id === "question")));
		assert.ok(!projected.some((m) => "id" in m && m.id === "old-1"));
	});

	it("counts retained reasoning when a compaction invalidates the provider usage anchor", () => {
		const kept = signed("kept", 8_000);
		const marker = newCompactionMarker("Earlier work", {
			firstKeptMessageId: kept.id, tokensBefore: 150_000, at: "fixture",
		});
		const messages = [signed("old", 100_000), kept, marker];
		assert.equal(estimateContextTokens(messages, model).lastUsageIndex, null);
		const projection = toLlmMessages(messages);
		assert.equal(estimateTokens(projection, model), estimateTokens(projection) - 2 + 8_000);
	});

	it("keeps an oversized newest assistant/tool group rather than orphaning its result", () => {
		const pending = {
			...signed("pending", 100_000),
			stopReason: "toolUse",
			content: [
				{ type: "thinking", thinking: "", thinkingSignature: "opaque" },
				{ type: "toolCall", id: "question", name: "quiz", arguments: {} },
			],
		} as LhMessage;
		const result = {
			id: "result", role: "toolResult", toolCallId: "question", toolName: "quiz",
			content: [{ type: "text", text: "answer" }], isError: false, timestamp: 2,
		} as LhMessage;
		const messages = [signed("old"), pending, result];
		assert.equal(compactionCutIndex(messages, 20_000, model), 1);
		assert.ok(estimateTokens(messages.slice(1), model) > 20_000, "the budget remains a soft group boundary");
	});
});

/** Golden outputs from the verified published pi-coding-agent 1.4.0
 * findCutPoint + estimateTokens helpers, executed in isolation on synthetic
 * message/metadata entries. No coding-agent dependency or private data.
 * Source compaction.js SHA256:
 * f51e78ef1da66b5803fc91e185f07b968f8f989ab9326b7744958416aad3f6f6
 * Update deliberately alongside the documented local port, not automatically.
 */

let serial = 0;
const user = (chars: number): LhMessage => ({ id: `u${serial++}`, role: "user", content: "u".repeat(chars), timestamp: 1 });
const assistant = (chars: number): LhMessage => ({ id: `a${serial++}`, role: "assistant", content: [{ type: "text", text: "a".repeat(chars) }], timestamp: 1 }) as LhMessage;
const call = (chars: number): LhMessage => ({ ...assistant(chars), content: [{ type: "text", text: "a".repeat(chars) }, { type: "toolCall", name: "quiz", arguments: {}, id: "c" }] }) as LhMessage;
const result = (chars: number): LhMessage => ({ id: `r${serial++}`, role: "toolResult", content: [{ type: "text", text: "r".repeat(chars) }], toolCallId: "c", toolName: "quiz", isError: false, timestamp: 1 });
const image = (): LhMessage => ({ id: `i${serial++}`, role: "user", content: [{ type: "image", data: "fixture", mimeType: "image/png" }], timestamp: 1 });
const metadata = (): LhMessage => ({ id: `m${serial++}`, role: "custom", customType: "plan-block", content: "invisible".repeat(1000), display: false, details: {}, timestamp: 1 });

test("local cutoff matches published native golden boundaries and estimator values", () => {
	const cases: [string, LhMessage[], number, number, number[]][] = [
		["exact threshold", [user(40), user(40), user(40)], 20, 1, [10, 10, 10]],
		["under budget", [user(4), assistant(4)], 20, 0, [1, 1]],
		["split turn", [user(400), assistant(40), assistant(40)], 15, 1, [100, 10, 10]],
		["completed result boundary", [user(400), call(4), result(400), user(40)], 30, 3, [100, 3, 100, 10]],
		["oversized trailing result", [user(400), user(40), call(4), result(400)], 30, 2, [100, 10, 3, 100]],
		["multiple trailing results", [user(400), call(4), result(200), result(200)], 30, 1, [100, 3, 50, 50]],
		["image allowance", [user(400), image(), user(40)], 1000, 1, [100, 1200, 10]],
		["empty trailing text", [user(400), assistant(0), user(0)], 30, 0, [100, 0, 0]],
		["pending call", [user(400), user(400), call(4)], 10, 1, [100, 100, 3]],
	];
	for (const [name, messages, budget, expected, tokens] of cases) {
		assert.equal(compactionCutIndex(messages, budget), expected, name);
		assert.deepEqual(messages.map((message) => estimateMessageTokens(message)), tokens, name);
	}
	assert.equal(compactionCutIndex([user(400), metadata(), assistant(40), metadata(), user(40)], 15), 1, "adjacent invisible metadata stays with the cut");
	assert.equal(KEEP_RECENT_TOKENS, 20_000);
});

test("chained cutoff operates on active retained history, never the previous summary or discarded prefix", () => {
	const old = user(400_000);
	const kept = user(40);
	const marker = newCompactionMarker("summary".repeat(100_000), { firstKeptMessageId: kept.id, tokensBefore: 100_000, at: "fixture" });
	const messages = [old, kept, assistant(40), marker, user(40)];
	assert.equal(compactionCutIndex(messages, 100), 1, "retained tail fits; no progress");
	assert.equal(compactionCutIndex(messages, 15), 2, "old summary does not consume the kept-tail budget");
});

test("opaque signatures remain unmeasured and preserved; system/image allowances match native", () => {
	const signed = { ...assistant(4), content: [{ type: "thinking", thinking: "", thinkingSignature: "opaque".repeat(100_000) }] } as LhMessage;
	assert.equal(estimateMessageTokens(signed), 0);
	assert.equal((signed as { content: { thinkingSignature: string }[] }).content[0]!.thinkingSignature.length, 600_000);
	const system = { role: "system", content: [{ type: "image", data: "fixture", mimeType: "image/png" }], sections: { a: "abcd" }, toolsAdded: [{ name: "fixture" }] };
	assert.equal(estimateMessageTokens(system as never), Math.ceil((4800 + 4 + JSON.stringify(system.toolsAdded).length) / 4));
});

const selected = { provider: "claude-code", id: "opus" };
const stamp = { provider: "claude-code", api: "claude-code-cli", model: "opus" };
const report: LhMessage = { ...fauxAssistantMessage("Explanation"), ...stamp, id: "reported", cliContextWindow: 1_000_000 };
const local: LhMessage = { ...fauxAssistantMessage("", { stopReason: "error", errorMessage: SIDE_CONTEXT_BUDGET_ERROR }), ...stamp, id: "local" };
const marker = newCompactionMarker("Summary", { firstKeptMessageId: report.id, tokensBefore: 60_000, at: "2026-11-10T00:00:00Z" });
const resolve = (messages: LhMessage[], retry = true) => sideContextWindow(messages, selected, undefined, retry);

describe("side admission's genuine CLI window", () => {
	it("uses matching session metadata, never the CLI catalog placeholder", () => {
		assert.equal(resolve([report]), 1_000_000);
		assert.equal(sideContextWindow([], selected, 1_000_000, false), undefined);
		assert.equal(sideContextWindow([report], { provider: "openai", id: "opus" }, 128_000, false), 128_000);
	});
	it("recovers repeated historical local refusals only on Retry, without mutating them", () => {
		const messages = [report, local, { ...local, id: "local-again" }];
		const before = structuredClone(messages);
		assert.equal(resolve(messages), 1_000_000);
		assert.equal(resolve(messages, false), undefined);
		assert.deepEqual(messages, before);
	});
	it("does not borrow another identity or a report before compaction", () => {
		assert.equal(sideContextWindow([report], { ...selected, id: "sonnet" }, undefined, true), undefined);
		assert.equal(resolve([report, marker, local]), undefined);
		assert.equal(resolve([report, marker, { ...report, id: "fresh-after-compaction" }, local]), 1_000_000);
	});
	it("stops at a fresh response with absent/invalid/different metadata, including one before local refusals", () => {
		for (const patch of [{ cliContextWindow: undefined }, { cliContextWindow: 0 }, { cliContextWindow: -1 }, { cliContextWindow: 1.5 },
			{ model: "sonnet" }, { provider: "another-provider" }]) {
			const fresh = { ...report, id: "fresh", ...patch } as LhMessage;
			assert.equal(resolve([report, fresh, local]), undefined);
		}
	});
	for (const [label, patch] of Object.entries({
		"other error": { errorMessage: "Transport failed" }, "normal stop": { stopReason: "stop" }, "abort": { stopReason: "aborted" },
		"other provider": { provider: "another-provider" }, "other model": { model: "sonnet" }, "other API": { api: "anthropic-messages" },
		"nonempty output": { content: [{ type: "text", text: "Partial provider output" }] }, "thinking output": { content: [{ type: "thinking", thinking: "" }] },
		"response ID": { responseId: "provider-response" }, "window field": { cliContextWindow: 0 }, "missing usage": { usage: undefined },
		...Object.fromEntries(["input", "output", "cacheRead", "cacheWrite", "totalTokens", "reasoning", "cacheWrite1h"].map(key => [`nonzero ${key}`, { usage: { ...local.usage, [key]: 1 } }])),
		"nonzero cost": { usage: { ...local.usage, cost: { ...local.usage.cost, total: 1 } } },
	})) {
		it(`never classifies ${label} as a recognized zero-dispatch local refusal`, () => {
			assert.equal(resolve([report, { ...local, ...patch } as LhMessage]), undefined);
		});
	}
});
