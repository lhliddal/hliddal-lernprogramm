import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { createLocalPdfTool } from "../src/agent/tools/local-pdf.ts";
import { isPdfAccess } from "../src/core/contracts/jobs.ts";
import { contextMeter } from "../src/core/context-metrics.ts";
import { projectPdfHistory } from "../src/core/pdf-history.ts";
import { toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";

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
