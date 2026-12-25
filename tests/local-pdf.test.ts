import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createLocalPdfTool, openLocalPdf } from "../src/agent/tools/local-pdf.ts";
import { getHeadless } from "../src/agent/subagents/headless.ts";
import { isPdfAccess } from "../src/core/contracts/jobs.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const fixture = join(import.meta.dirname, "fixtures", "sample-3page.pdf");

it("distinguishes navigation from evidence and includes marked answers in the original image", async t => {
	const dir = mkdtempSync(join(tmpdir(), "local-pdf-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "marked.pdf");
	writeFileSync(path, tinyPdf([{
		runs: [
			{ text: "1. Grundlagen", x: 30, y: 680, size: 20 },
			{ text: "Aufgabe 2 (1 Punkt)", x: 30, y: 630 },
		],
	}, {
		runs: [{ text: "Q17: A B C D", x: 30, y: 685 }],
		rects: [{ x: 62, y: 682, width: 10, height: 12, rgb: [0, 0, 0] }],
	}]));
	const tool = createLocalPdfTool();
	const info = await tool.execute("a", { path, action: "info" });
	assert.match(JSON.stringify(info.content), /p1 Aufgabe 2.*p2 Q17.*p1-2 1\. Grundlagen/);
	assert.ok(isPdfAccess(info.details));
	assert.deepEqual(info.details.pagesRead, []);
	const search = await tool.execute("b", { path, action: "search", query: "Q17" });
	assert.ok(isPdfAccess(search.details));
	assert.deepEqual(search.details.pagesRead, []);
	assert.deepEqual(search.details.pagesConsulted, [2]);
	const focused = await tool.execute("focused", { path, action: "render", query: "Q17", dpi: 72 });
	assert.ok(isPdfAccess(focused.details));
	assert.deepEqual(focused.details.coverage.visual, [2]);
	assert.equal(focused.content[1]?.type, "image");
	const extract = await tool.execute("c", { path, action: "extract", pages: "2" });
	assert.ok(isPdfAccess(extract.details));
	assert.equal(extract.details.edition, info.details.edition);
	assert.deepEqual(extract.details.coverage.text, []);
	assert.deepEqual(extract.details.coverage.visual, [2]);
	assert.equal(extract.content[1]?.type, "image");
	assert.equal(JSON.stringify(extract.details).includes("base64"), false);
	const plain = await tool.execute("plain", { path, action: "extract", pages: "2", images: false });
	assert.ok(isPdfAccess(plain.details));
	assert.equal(plain.content.length, 1);
	assert.deepEqual(plain.details.coverage.text, [2]);
	assert.deepEqual(plain.details.coverage.visual, []);
	const forced = await tool.execute("forced", { path, action: "extract", pages: "1", images: true, dpi: 72 });
	assert.equal(forced.content[1]?.type, "image");

	const open = await openLocalPdf(path, undefined);
	writeFileSync(path, tinyPdf([{ runs: [{ text: "A new page", x: 30, y: 685 }] }]));
	await assert.rejects(open.close(), /changed during reading/);
	const fresh = await tool.execute("d", { path, action: "extract", pages: "1" });
	assert.ok(isPdfAccess(fresh.details));
	assert.notEqual(fresh.details.edition, info.details.edition);
	assert.match(JSON.stringify(fresh.content), /A new page/);
});

it("offers the whole directory and stable search continuations beyond an attachment's initial sample", async t => {
	const dir = mkdtempSync(join(tmpdir(), "local-pdf-"));
	const path = join(dir, "long.pdf");
	writeFileSync(path, tinyPdf(Array.from({ length: 111 }, (_, i) => ({ runs: [
		{ text: (i + 1) + ". A technical section about torque, rotational motion and fluids in large hydraulic systems", x: 30, y: 680 },
	] }))));
	const pdf = await openLocalPdf(path, undefined, { isolated: true });
	t.after(() => pdf.close());
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const sample = await pdf.execute("info", {});
	assert.match(sample.text, /text sampled on pages/);
	assert.equal(pdf.source.edition.text.size, 10);
	const scope = await pdf.execute("info", { pages: "101-102" });
	assert.match(scope.text, /p101 101\. A technical section/);
	assert.doesNotMatch(scope.text, /p103 /);
	assert.ok(pdf.source.edition.text.size <= 12);
	const all = await pdf.execute("info", { pages: "all" });
	const offset = Number(all.text.match(/Continue info with offset=(\d+)/)?.[1]);
	assert.ok(offset > 0);
	const tail = await pdf.execute("info", { pages: "all", offset });
	assert.match(tail.text, /p111 111\. A technical section/);
	const options = { pages: "64-111", queries: ["torque", "111", "nothing"] };
	const first = await pdf.execute("search", options);
	assert.match(first.text, /"torque": 64-111/);
	assert.match(first.text, /"nothing": no matches/);
	assert.match(first.text, /Continue search with offset=40/);
	const last = await pdf.execute("search", { ...options, offset: 40 });
	assert.deepEqual([...(first.text + last.text).matchAll(/=== Page (\d+),/g)].map(m => Number(m[1])),
		Array.from({ length: 48 }, (_, i) => i + 64));
	assert.deepEqual(pdf.evidence().pagesRead, []);
});

it("selects pages through spelling variants, explains a miss and reports ignored pages", async t => {
	const dir = mkdtempSync(join(tmpdir(), "local-pdf-"));
	const path = join(dir, "variants.pdf");
	writeFileSync(path, tinyPdf([
		{ runs: [{ text: "Coulomb force", x: 30, y: 685 }] },
		{ runs: [{ text: "Lorentz-Kraft on a conductor", x: 30, y: 685 }] },
	]));
	const pdf = await openLocalPdf(path, undefined, { isolated: true });
	t.after(() => pdf.close());
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const found = await pdf.execute("search", { query: "Lorentzkraft" });
	assert.match(found.text, /Spelling-variant matches only.*"Lorentzkraft"/);
	assert.match(found.text, />>> Lorentz-Kraft on a conductor/);
	assert.doesNotMatch(found.text, /does not prove absence/);
	const extract = await pdf.execute("extract", { query: "Lorentzkraft", images: false });
	assert.match(extract.text, /--- Page 2 ---/);
	assert.doesNotMatch(extract.text, /--- Page 1 ---/);
	const literal = await pdf.execute("search", { query: "force" });
	assert.doesNotMatch(literal.text, /Spelling-variant|does not prove/);
	for (const action of ["search", "extract"]) {
		const miss = await pdf.execute(action, { query: "Hall effect" });
		assert.match(miss.text, /does not prove absence/);
	}
	const partly = await pdf.execute("extract", { pages: "1,40", images: false });
	assert.match(partly.text, /Ignored in pages: 40 \(outside 1-2\)\./);
	await assert.rejects(pdf.execute("render", { pages: "40" }), /PDF has 2 pages\. Ignored in pages: 40/);
});

it("reports text gaps and leaves scans visually accessible even without a prepared profile", async () => {
	const path = join(import.meta.dirname, "fixtures", "scanned-ccitt.pdf");
	const tool = createLocalPdfTool(undefined, true);
	const search = await tool.execute("search", { path, action: "search", query: "diagram" });
	assert.ok(isPdfAccess(search.details));
	assert.deepEqual(search.details.coverage.noText, [1]);
	assert.match(JSON.stringify(search.content), /No searchable text on pages 1/);
	const scan = await tool.execute("scan", { path, action: "extract", pages: "1" });
	assert.ok(isPdfAccess(scan.details));
	assert.deepEqual(scan.details.coverage.text, []);
	assert.deepEqual(scan.details.coverage.visual, [1]);
	assert.equal(scan.content[1]?.type, "image");
});

it("returns page choices for an ambiguous crop without rendering guesses", async () => {
	const tool = createLocalPdfTool();
	const result = await tool.execute("crop", {
		path: fixture, action: "render", query: ".+", literal: false,
		crop: { x: 0, y: 0, width: 0.25, height: 0.25 },
	});
	assert.ok(isPdfAccess(result.details));
	assert.deepEqual(result.details.pagesRead, []);
	assert.equal(result.content.length, 1);
	assert.match(JSON.stringify(result.content), /Multiple locations: 1-3/);
});

it("selects original pages independently of text volume and orients a broad search without rendering", async t => {
	const dir = mkdtempSync(join(tmpdir(), "pdf-focused-"));
	const path = join(dir, "lecture.pdf");
	const dense = Array.from({ length: 110 }, (_, i) => ({
		text: "The measurements were repeated. ".repeat(4), x: 30, y: 680 - i * 6, size: 5,
	}));
	writeFileSync(path, tinyPdf(["First", "Second", "Third", "Fourth"].map((section, i) => ({
		runs: [{ text: section + " lecture" + (i < 2 ? " on oscillation" : ""), x: 30, y: 730 }, ...i < 2 ? dense : []],
	}))));
	const pdf = await openLocalPdf(path, undefined, { isolated: true });
	t.after(() => pdf.close());
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const broad = await pdf.execute("render", { query: "lecture", dpi: 72 });
	assert.equal(broad.images.length, 0);
	assert.match(broad.text, /Multiple locations: 1-4/);
	assert.match(broad.text, /Fourth lecture/);
	assert.deepEqual(pdf.evidence().pagesRead, []);
	assert.ok([1, 2].reduce((n, i) => n + pdf.source.edition.text.get(i)!.length, 0) > 24_000);
	const focused = await pdf.execute("render", { queries: ["First lecture", "Second lecture", "lecture"], dpi: 72 });
	assert.deepEqual(focused.images.map(image => image.page), [1, 2]);
	assert.match(focused.text, /Multiple locations: 1-4/);
	assert.doesNotMatch(focused.text, /measurements/);
});

it("retains available text once after an automatic image failure without claiming visual evidence", async t => {
	const dir = mkdtempSync(join(tmpdir(), "pdf-fallback-"));
	const path = join(dir, "handout.pdf");
	writeFileSync(path, tinyPdf([
		{ runs: [{ text: "Marked question", x: 30, y: 680 }], rects: [{ x: 30, y: 630, width: 10, height: 8, rgb: [0, 0, 0] }] },
		{ image: true },
		{ runs: [{ text: "Plain text", x: 30, y: 680 }] },
	]));
	const pdf = await openLocalPdf(path, undefined, {
		isolated: true, headless: { ...getHeadless(), renderPdfPages: async () => [] },
	});
	t.after(() => pdf.close());
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const result = await pdf.execute("extract", { pages: "all" });
	assert.match(result.text, /Incomplete text fallback for pages 1\./);
	assert.equal(result.text.match(/Marked question/g)?.length, 1);
	assert.equal(result.text.match(/Plain text/g)?.length, 1);
	const { coverage, pagesRead } = pdf.evidence();
	assert.deepEqual(coverage.missingVisual, [1, 2]);
	assert.deepEqual(coverage.noText, [2]);
	assert.deepEqual(coverage.visual, []);
	assert.deepEqual(coverage.text, [1, 3]);
	assert.deepEqual(pagesRead, [1, 3]);
});

it("respects the model's image budget and reports cropped, deferred and unavailable pages separately", async () => {
	const tool = createLocalPdfTool({ input: ["text", "image"], inputLimits: { images: { maxPerMessage: 1 } } });
	const batch = await tool.execute("a", { path: fixture, action: "render", pages: "1-3" });
	assert.ok(isPdfAccess(batch.details));
	assert.deepEqual(batch.details.pagesRead, [1]);
	assert.deepEqual(batch.details.coverage.deferred, [2, 3]);
	assert.deepEqual(batch.details.coverage.missingVisual, []);
	assert.equal(batch.content[1]?.type, "image");
	const crop = { x: 0.1, y: 0.2, width: 0.3, height: 0.25 };
	const zoom = await tool.execute("b", { path: fixture, action: "render", pages: "2", crop });
	assert.ok(isPdfAccess(zoom.details));
	assert.deepEqual(zoom.details.coverage.cropped, [2]);
	assert.equal(zoom.content[1]?.type, "image");
	const textOnly = createLocalPdfTool({ input: ["text"] });
	const missing = await textOnly.execute("c", { path: fixture, action: "render", pages: "1" });
	assert.ok(isPdfAccess(missing.details));
	assert.deepEqual(missing.details.coverage.missingVisual, [1]);
	assert.deepEqual(missing.details.pagesRead, []);
	assert.deepEqual(missing.details.coverage.visual, []);
	assert.equal(missing.content.length, 1);
});

it("keeps prose as text and delivers visual ranges beyond six, with an exact continuation at a model limit", async t => {
	const dir = mkdtempSync(join(tmpdir(), "visual-range-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, "pages.pdf");
	writeFileSync(path, tinyPdf(Array.from({ length: 10 }, (_, i) => ({
		runs: [{ text: i ? "Diagram " + i : "Only prose here", x: 30, y: 680 }],
		rects: i ? [{ x: 62, y: 600, width: 10, height: 12, rgb: [0, 0, 0] as [number, number, number] }] : [],
	}))));
	const args = { action: "extract" as const, path, pages: "1-8,10", dpi: 72 };
	const full = await createLocalPdfTool().execute("full", args);
	assert.ok(isPdfAccess(full.details));
	assert.deepEqual(full.details.coverage.text, [1]);
	assert.deepEqual(full.details.coverage.visual, [2, 3, 4, 5, 6, 7, 8, 10]);
	assert.equal(full.content.filter(b => b.type === "image").length, 8);
	const limited = createLocalPdfTool({ input: ["text", "image"], inputLimits: { images: { maxPerRequest: 5 } } });
	const partial = await limited.execute("start", args);
	assert.ok(isPdfAccess(partial.details));
	assert.deepEqual(partial.details.coverage.deferred, [7, 8, 10]);
	assert.deepEqual(partial.details.pagesRead, [1, 2, 3, 4, 5, 6]);
	assert.ok(partial.content[0]?.type === "text" && partial.content[0].text.includes('pages="7-8, 10"'));
	const end = await limited.execute("end", { ...args, action: "render", pages: "7-8, 10" });
	assert.ok(isPdfAccess(end.details));
	assert.deepEqual(end.details.coverage.visual, [7, 8, 10]);
});
