import { test } from "node:test";
import assert from "node:assert/strict";
import { analyseChat, compare } from "../scripts/learning-usage.ts";
import { contextMeter } from "../src/core/context-metrics.ts";
import type { ChatRecord, TurnUsage } from "../src/core/contracts/chat.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const turn = (messageId: string): TurnUsage => ({
	id: "t-" + messageId, messageId, at: new Date(500).toISOString(), model: "test:model",
	steps: [{ inputTokens: 10, outputTokens: 20, cacheReadTokens: 100, cacheWriteTokens: 15, reasoningTokens: 4 }],
});
function fixture(): ChatRecord {
	const answer = (id: string) => ({ id, role: "assistant", content: [{ type: "text", text: "private" }], timestamp: 100, stopReason: "stop" });
	const pdf = (id: string, page: number, edition: string, deferred: number[] = []) => ({
		id, role: "toolResult", toolName: "pdf", content: [], timestamp: 300, durationMs: 100,
		details: {
			path: "/private/path", edition, action: "render", pagesRead: [page], pagesConsulted: [page],
			coverage: { total: 15, text: [], visual: [page], partial: [], typst: [], missingVisual: [], deferred }
		},
	});
	const messages = [
		answer("a"), pdf("p1", 1, "X", [11]), pdf("p2", 2, "X"),
		{ role: "custom", id: "cut", customType: "compaction", details: { firstKeptMessageId: "p2" } },
		answer("b"), pdf("p3", 1, "X"), pdf("p4", 2, "X"), pdf("p5", 11, "Y"),
		answer("c"), pdf("p6", 11, "X"),
	] as LhMessage[];
	return {
		id: "chat", title: "private", createdAt: "", updatedAt: "", messages,
		turns: [turn("a"), turn("cut"), turn("b"), turn("c")]
	};
}

test("usage reports separate background work, partial timing and overlapping calls", () => {
	const chat = fixture();
	const report = analyseChat(chat);
	assert.equal(report.totals.input, 375);
	assert.equal(report.totals.output, 60);
	assert.equal(report.allTurns.output, 80);
	assert.equal(report.extra[0]?.kind, "compaction");
	assert.equal(report.rows[0]?.toolMs, 100);
	assert.equal(report.rows[0]?.firstTextMs, undefined);
	assert.equal(report.rows[0]?.assistantStartToSaveMs, 400);
	assert.doesNotMatch(JSON.stringify(report), /private/);
	chat.turns![0]!.steps[0]!.cacheWriteTokens = undefined;
	const partial = analyseChat(chat);
	assert.equal(partial.totals.write, undefined);
	assert.equal(partial.totals.input, undefined);
	assert.equal(compare(report.rows, partial.rows).find(r => r.field === "write")?.delta, undefined);
	Object.assign(chat.messages[1]!, { details: "legacy receipt" });
	const legacy = analyseChat(chat);
	assert.equal(legacy.rows[0]?.pdf.untracked, 1);
	assert.equal(compare(report.rows, legacy.rows).find(r => r.field === "images")?.delta, undefined);
});

test("only the correct edition closes a gap and only a reread before the actual cut counts as removed", () => {
	const chat = fixture();
	const meter = contextMeter({ trigger: "interactive", mode: "ilm", thresholdTokens: 20000 });
	meter.observe(chat.messages.slice(0, 4), []);
	chat.turns![2]!.contextMetrics = meter.result;
	chat.messages.splice(6, 0, { role: "user", id: "steer", timestamp: 200, content: "private" });
	const { rows } = analyseChat(chat);
	assert.deepEqual(rows[0]?.pdf.unresolved, [{ document: 1, pages: "11" }]);
	assert.equal(rows[0]?.reloadedWithEmptyProjection, undefined);
	assert.equal(rows[1]?.reloadedWithEmptyProjection, 2);
	assert.equal(rows[1]?.pdf.fromPreviousTurn, 2);
	assert.equal(rows[1]?.pdf.afterCut, 1);
	assert.equal(rows[1]?.pdf.pending, 1);
	assert.equal(rows[2]?.pdf.resolved, 1);
	assert.equal(rows[2]?.pdf.pending, 0);
});

test("paired comparisons use server timings and report resumed sessions separately from local replay", () => {
	const chat = fixture();
	const meter = contextMeter({ trigger: "interactive", mode: "ilm", thresholdTokens: 20000 });
	meter.observe([], []);
	Object.assign(chat.turns![0]!, { firstTextMs: 200, durationMs: 500, contextMetrics: meter.result });
	Object.assign(chat.turns![2]!, { firstTextMs: 100, durationMs: 600, contextMetrics: { ...meter.result, claudeResumed: true } });
	const { rows } = analyseChat(chat);
	const diff = compare(rows.slice(0, 1), rows.slice(1, 2));
	assert.equal(diff.find(r => r.field === "medianFirstTextMs")?.pct, -50);
	assert.equal(diff.find(r => r.field === "medianDurationMs")?.delta, 100);
	assert.equal(diff.find(r => r.field === "claudeResumes")?.delta, 1);
});

test("delivery timing counts paid preparation once and reports only acknowledged receipts", () => {
	const chat = fixture();
	const meter = contextMeter({ trigger: "interactive", mode: "ilm", thresholdTokens: 200_000 });
	meter.observe([], []);
	const step = { ...turn("a").steps[0]!, cacheWrite1hTokens: 5 };
	const usage = { input: 10, output: 20, cacheRead: 100, cacheWrite: 15, totalTokens: 145 };
	const answer = chat.messages[0]!;
	chat.messages = [
		{ ...answer, content: [], usage },
		{ ...answer, id: "parallel", content: [], usage: { totalTokens: 0 } },
		{ ...answer, id: "public", usage },
		{ ...answer, id: "receipt", content: [], usage, claudeReceipt: true },
	] as LhMessage[];
	chat.turns = [{ ...turn("a"), model: "claude-code:opus", steps: [step, step, step],
		contextMetrics: { ...meter.result!, claudeReuse: "resumed" }, firstVisibleTextMs: 275, firstTextMs: 200 }];
	const row = analyseChat(chat).rows[0]!;
	assert.equal(row.stepsBeforeText, 1);
	assert.equal(row.firstVisibleTextMs, 275);
	assert.equal(row.write1h, 15);
	assert.equal(row.receipt?.input, 125);
	assert.equal(row.totals.nonRead, 75);
	assert.equal(row.totals.input, 375);
});
