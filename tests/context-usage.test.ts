import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { ANTIGRAVITY_PROVIDER, measuredContextTokens, newCompactionMarker, toLlmMessages, type LhMessage } from "../src/core/index.ts";
import { SessionModel } from "../components/session-core.ts";
import { join } from "node:path";
import { createLocalPdfTool } from "../src/agent/tools/local-pdf.ts";
import { isPdfAccess } from "../src/core/contracts/jobs.ts";
import { contextMeter } from "../src/core/context-metrics.ts";
import { projectPdfHistory } from "../src/core/pdf-history.ts";
import { sessionCacheHitRate } from "../src/core/prices.ts";
import type { CallUsage, TurnUsage } from "../src/core/contracts.ts";

function assistant(id: string, stopReason: AssistantMessage["stopReason"] = "stop", total = 999_999): LhMessage {
	return { id, role: "assistant", content: [{ type: "text", text: "fixture" }], api: "openai-completions", provider: "openrouter", model: "fixture", stopReason, timestamp: 1,
		usage: { input: 10_000, output: 1_000, cacheRead: 70_000, cacheWrite: 2_000, reasoning: 500, totalTokens: total, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as LhMessage;
}
const marker = () => newCompactionMarker("educational summary", { firstKeptMessageId: "old", tokensBefore: 110_001, at: "fixture" });

test("meter sums four disjoint fields, ignoring reasoning subset and totalTokens overrides", () => {
	assert.equal(measuredContextTokens([assistant("old")]), 83_000);
	assert.equal(measuredContextTokens([]), null);
	for (const stop of ["stop", "length", "toolUse"] as const) assert.equal(measuredContextTokens([assistant("a", stop)]), 83_000);
});

test("newest marker invalidates retained pre-cut usage; summarizer money log cannot supply a measurement", () => {
	const old = assistant("old");
	assert.equal(measuredContextTokens([old, marker()]), null);
	assert.equal(measuredContextTokens([old, marker(), assistant("fresh")]), 83_000);
	assert.equal(measuredContextTokens([old, marker(), assistant("fresh"), marker()]), null);
	// The summarizer is logged as a money-channel turn, never an assistant
	// in the native conversation list. No money-channel input exists here.
});

test("errors, aborts, all-zero/invalid usage and unfinished slots preserve the previous valid reading", () => {
	const old = assistant("old");
	for (const stop of ["error", "aborted"] as const) assert.equal(measuredContextTokens([old, assistant("bad", stop)]), 83_000);
	const zero = assistant("zero") as AssistantMessage & { id: string };
	zero.usage = { ...zero.usage, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	assert.equal(measuredContextTokens([old, zero]), 83_000);
	assert.equal(measuredContextTokens([zero]), null);
	assert.equal(measuredContextTokens([old, assistant("partial")], new Set(["partial"])), 83_000);
	assert.equal(measuredContextTokens([marker(), assistant("bad", "error")]), null);
});

test("Antigravity occupancy is measured separately from cumulative usage, and not sent to the model", () => {
	const agy = { ...assistant("agy"), provider: ANTIGRAVITY_PROVIDER, cliContextUsed: 35_000 } as LhMessage;
	const reloaded = JSON.parse(JSON.stringify(agy)) as LhMessage;
	const occupancy = (messages: LhMessage[], incompleteIds?: ReadonlySet<string>) => measuredContextTokens(messages, incompleteIds, true);
	assert.equal(occupancy([reloaded]), 35_000);
	assert.equal(occupancy([reloaded], new Set(["agy"])), null);
	assert.equal(occupancy([{ ...agy, stopReason: "aborted" } as LhMessage]), null);
	for (const used of [undefined, 0, -1, 1.5, Infinity]) {
		assert.equal(occupancy([{ ...agy, cliContextUsed: used }]), null, "cumulative usage cannot serve as occupancy fallback");
	}
	assert.equal(occupancy([agy, marker()]), null);
	assert.ok(!("cliContextUsed" in toLlmMessages([agy])[0]!));
	assert.equal(agy.cliContextUsed, 35_000);
	assert.equal(measuredContextTokens([{ ...assistant("other"), cliContextUsed: 123 }]), 83_000);
	const model = new SessionModel({ chatId: "fixture", initialMessages: [] });
	model.applyWireEvent({ type: "message_start", message: agy });
	model.applyWireEvent({ type: "message_update", message: agy });
	assert.equal(model.getState("antigravity:fixture").contextTokens, null);
	model.applyWireEvent({ type: "message_end", message: agy });
	assert.equal(model.getState("antigravity:fixture").contextTokens, 35_000);
});

test("the ordinary meter uses 0.8.0 usage buckets after a saved Antigravity reply", () => {
	const agy = { ...assistant("former-native"), provider: ANTIGRAVITY_PROVIDER, cliContextWindow: 66_000, cliContextUsed: 2_000 } as LhMessage;
	const model = new SessionModel({ chatId: "fixture", initialMessages: [agy] });
	assert.equal(model.getState().contextTokens, 83_000, "an unresolved picker must not select native occupancy");
	assert.equal(model.getState("antigravity:fixture").contextTokens, 2_000);
	assert.equal(model.getState("openrouter:fixture").contextTokens, 83_000, "the denominator can change before the first new reply");
	assert.equal(model.getState("claude-code:opus").contextTokens, 83_000);
	assert.equal(measuredContextTokens([{ ...agy, cliContextUsed: undefined }]), 83_000, "missing native metadata does not hide legacy usage");
	model.applyWireEvent({ type: "message_end", message: assistant("fresh") });
	assert.equal(model.getState().contextTokens, 83_000);
});

test("live terminal-looking message_update is not completion; each message_end updates immediately", () => {
	const model = new SessionModel({ chatId: "fixture", initialMessages: [assistant("old")] });
	const fresh = assistant("live") as AssistantMessage & { id: string };
	fresh.usage = { ...fresh.usage, input: 20_000 };
	model.applyWireEvent({ type: "message_start", message: fresh });
	model.applyWireEvent({ type: "message_update", message: fresh });
	assert.equal(model.getState().contextTokens, 83_000);
	model.applyWireEvent({ type: "message_end", message: fresh });
	assert.equal(model.getState().contextTokens, 93_000);
	model.applyWireEvent({ type: "message_start", message: assistant("next") });
	assert.equal(model.getState().contextTokens, 93_000);
	model.applyWireEvent({ type: "message_end", message: assistant("next", "toolUse") });
	assert.equal(model.getState().contextTokens, 83_000);
	model.setMessages([assistant("old"), marker()]);
	assert.equal(model.getState().contextTokens, null);
});

test("the PDF receipt records local pressure separately from supplied pages and model content", async () => {
	const path = join(import.meta.dirname, "fixtures", "sample-3page.pdf");
	const tool = createLocalPdfTool(undefined, true, () => 1);
	const result = await tool.execute("example", { action: "render", path, pages: "1-3", dpi: 72 });
	assert.ok(isPdfAccess(result.details));
	assert.deepEqual(result.details.selection, { selected: 3, countDeferred: 2, rendered: 1 });
	assert.deepEqual(result.details.coverage.deferred, [2,3]);
	assert.ok(!JSON.stringify(result.content).includes("countDeferred"));
	const meter = contextMeter({ trigger: "interactive", mode: "ilm", thresholdTokens: 20000 });
	const read = { id: "stored", role: "toolResult", toolCallId: "example", toolName: "pdf", details: result.details,
		content: [{ type: "text", text: "private".repeat(500) }], timestamp: 100, isError: false } as LhMessage;
	const history = [read, { role: "assistant", id: "a", content: [], stopReason: "stop" }] as LhMessage[];
	const before = structuredClone(history);
	meter.observe(history, toLlmMessages(projectPdfHistory(history)));
	const next = { ...read, content: result.content } as LhMessage;
	meter.observe([next], toLlmMessages([next]));
	assert.deepEqual(history, before);
	assert.equal(meter.result?.first.previousPdfImages, 1);
	assert.equal(meter.result?.first.pdfImages, 0);
	assert.ok((meter.result?.first.archivedPdfChars ?? 0) > 2000);
	assert.equal(meter.result?.peakPdfImages, 1);
	assert.equal(meter.result?.projections, 2);
	assert.doesNotMatch(JSON.stringify(meter.result), /private|sample-3page|example/);
});

const step = (over: Partial<CallUsage> = {}): CallUsage => ({
	inputTokens: 100, outputTokens: 50, cacheReadTokens: 0,
	cacheWriteTokens: 0, reasoningTokens: 20, ...over,
});
const turn = (steps: CallUsage[], model = "fixture:model"): TurnUsage => ({
	id: "turn", messageId: "message", at: "2026-10-30T00:00:00Z", model, steps,
});

test("session cache hit rate weights every call by input tokens, not call percentages", () => {
	const turns = [
		turn([step({ inputTokens: 10, cacheReadTokens: 90 }), step({ inputTokens: 900 })]),
		turn([step({ inputTokens: 100, cacheReadTokens: 900 })], "unknown:unpriced"),
	];
	const before = structuredClone(turns);
	assert.equal(sessionCacheHitRate({ turns }), 990 / 2000);
	assert.deepEqual(turns, before, "the derived metric never mutates saved usage");
});

test("cache writes count once; output, reasoning and the one-hour subset do not inflate the denominator", () => {
	const turns = [turn([step({ inputTokens: 100, cacheReadTokens: 600,
		cacheWriteTokens: 300, cacheWrite1hTokens: 200, outputTokens: 50_000, reasoningTokens: 40_000 })])];
	assert.equal(sessionCacheHitRate({ turns }), 0.6);
	assert.equal(sessionCacheHitRate({ turns: [turn([step({ inputTokens: 0, cacheReadTokens: 100 })])] }), 1);
});

test("no recorded cache reads means hidden, not a fabricated zero-percent rate", () => {
	assert.equal(sessionCacheHitRate({}), null);
	assert.equal(sessionCacheHitRate({ turns: [] }), null);
	assert.equal(sessionCacheHitRate({ turns: [turn([])] }), null);
	for (const usage of [
		step({ cacheReadTokens: undefined, cacheWriteTokens: undefined }),
		step(), step({ cacheWriteTokens: 100 }), step({ inputTokens: 0 }),
	]) assert.equal(sessionCacheHitRate({ turns: [turn([usage])] }), null);
});

test("missing historical cache buckets contribute no recorded reuse, without requiring pricing or a catalog model", () => {
	assert.equal(sessionCacheHitRate({ turns: [
		turn([step({ inputTokens: 100, cacheReadTokens: undefined, cacheWriteTokens: undefined })]),
		turn([step({ inputTokens: 0, cacheReadTokens: 100, cacheWriteTokens: undefined })], "claude-code:opus"),
	] }), 0.5);
});

test("missing required input, invalid counts and overflow never produce a displayed rate", () => {
	const valid = step({ cacheReadTokens: 100 });
	assert.equal(sessionCacheHitRate({ turns: [turn([valid, step({ inputTokens: undefined })])] }), null);
	for (const field of ["inputTokens", "cacheReadTokens", "cacheWriteTokens"] as const) {
		for (const value of [-1, NaN, Infinity]) {
			assert.equal(sessionCacheHitRate({ turns: [turn([valid, step({ [field]: value })])] }), null);
		}
	}
	assert.equal(sessionCacheHitRate({ turns: [turn([step({ inputTokens: Number.MAX_VALUE, cacheReadTokens: Number.MAX_VALUE })])] }), null);
});
