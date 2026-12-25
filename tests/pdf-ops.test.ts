/**
 * pdf-ops (sources v0) — the pdfjs text layer against a committed fixture
 * (tests/fixtures/sample-3page.pdf: 3 pages, distinct subjects, "force" on
 * page 2 only). The render path (headless Chrome) is covered by the
 * pdf-reader loop tests via the headlessOverride fake.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { parsePageSpec, pdfExtract, pdfExtractWithPages, pdfInfo, pdfProbe, pdfSearch } from "../src/agent/subagents/pdf-ops.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const FIXTURE = path.join(import.meta.dirname, "fixtures", "sample-3page.pdf");

describe("pdf-ops — the pdfjs text layer", () => {
	it("maps folded spelling and wrapped search phrases back to the original lines without conflating identifiers or primes", async () => {
		const cache = { count: 2, text: new Map([
			[1, "Q10: 2.10\n\nQ1: 2.1\n\nKirchhoff’sche   Regel\n\nfür Stabili-\n\ntät und Eﬀekt.\n\nf'(x)"],
			[2, "Q1: other result"],
		]) };
		const { hits } = await pdfSearch("", ["Q1", "2.1", "Kirchhoffsche Regel für", "Stabilität", "Effekt", "f"], {
			pages: [1], literal: true, exact: true, contextLines: 0,
		}, cache);
		assert.deepEqual(hits.map(h => [h.page, h.line, h.endLine, h.terms]), [
			[1, 3, 3, ["Q1", "2.1"]],
			[1, 5, 7, ["Kirchhoffsche Regel für"]],
			[1, 7, 9, ["Stabilität"]],
			[1, 9, 9, ["Effekt"]],
			[1, 11, 11, ["f"]],
		]);
		assert.match(hits[1]!.context, /Kirchhoff’sche   Regel/);
		assert.match(hits[2]!.context, /Stabili-[\s>]+tät und Eﬀekt/);
		assert.equal((await pdfSearch("", "f(x)", { literal: true }, cache)).hits.length, 0);
	});

	it("reads math alphabets as plain letters and keeps distinct symbols distinct", async () => {
		const cache = { count: 1, text: new Map([[1, "𝐷𝑢𝑥𝑥\n\n𝑢(𝑥, 0) = ℎ(𝑥)\n\n𝑥 ∈ ℝ, x² und 𝒙"]]) };
		const find = async (query: string) => (await pdfSearch("", query, { literal: true, contextLines: 0 }, cache)).hits;
		assert.deepEqual((await find("uxx")).map(h => [h.line, h.tolerant]), [[1, undefined]]);
		assert.deepEqual((await find("h(x)")).map(h => h.line), [3]);
		assert.deepEqual((await find("u(x,0)")).map(h => [h.line, h.tolerant]), [[3, ["u(x,0)"]]]);
		assert.deepEqual((await find("u_{xx}")).map(h => [h.line, h.tolerant]), [[1, ["u_{xx}"]]]);
		assert.deepEqual(await find("x2"), []);
		assert.equal((await find("ℝ")).length, 1);
		assert.equal((await pdfSearch("", "uxx", {}, cache)).hits.length, 1);
	});

	it("tries spelling variants only for terms without a literal hit and marks them", async () => {
		const cache = { count: 2, text: new Map([
			[1, "Fourier-Reihen und Lorentz-Kraft\n\nThévenin, Padé, Zero-order hold\n\nWärmeleitung, Maßstab"],
			[2, "Fourierintegral"],
		]) };
		const variants = ["Fourierreihe", "Lorentzkraft", "Thevenin", "Pade", "zero order hold", "Waermeleitung", "Massstab"];
		const { hits } = await pdfSearch("", [...variants, "Fourierintegral"], { literal: true, contextLines: 0 }, cache);
		assert.deepEqual(hits.flatMap(h => h.tolerant ?? []).sort(), [...variants].sort());
		assert.deepEqual(hits.at(-1), { page: 2, line: 1, endLine: 1, terms: ["Fourierintegral"], context: ">>> Fourierintegral" });
		assert.match(hits[0]!.context, /Fourier-Reihen/);
		assert.equal((await pdfSearch("", variants, { literal: true, exact: true }, cache)).hits.length, 0);
		assert.equal((await pdfSearch("", variants, {}, cache)).hits.length, 0);
	});

	it("does not invent words or formulas from variant spellings", async () => {
		const cache = { count: 1, text: new Map([[1, [
			"in der Aufgabe: an ODE, not every state", "Bär und schön", "Table 10 5", "The expansion of 𝑄Bertrand and 𝑒𝑔ext", "the heat", "𝑇100%", "𝑎 nicht",
		].join("\n\n")]]) };
		const { hits } = await pdfSearch("", ["Inder", "Anode", "Note", "Bar", "schon", "105", "a_n", "e^x", "e^At", "T_1"], { literal: true }, cache);
		assert.deepEqual(hits, []);
	});

	it("detects layout-sensitive equations and preserves the printed spelling on a literal lookup", async t => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-formula-"));
		t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
		const file = path.join(dir, "formula.pdf");
		fs.writeFileSync(file, tinyPdf([{ runs: [
			{ text: "Coulomb’sches Gesetz", x: 30, y: 720 },
			{ text: "F = k Q q / r", x: 30, y: 690 },
			{ text: "2", x: 89, y: 694, size: 6 },
		] }]));
		const info = await pdfInfo(file);
		assert.ok(info.pages[0]?.layout_sensitive);
		const { hits } = await pdfSearch(file, "Coulomb'sches", { literal: true });
		assert.match(hits[0]!.context, /Coulomb’sches/);
	});

	it("does not credit pages beyond the extraction budget", async () => {
		const first = await pdfExtract(FIXTURE, "1");
		const result = await pdfExtractWithPages(FIXTURE, "all", first.length);
		assert.deepEqual(result.pagesRead, [1]);
		assert.deepEqual(result.pagesShown, [1]);
		const next = await pdfExtractWithPages(FIXTURE, "all", first.length + 26);
		assert.equal(next.partial, 2);
		assert.deepEqual(next.pagesShown, [1, 2]);
		assert.match(result.text, /Output truncated/);
	});

	it("pdfInfo triages every page (count, text lengths, image counts, math density)", async () => {
		const info = await pdfInfo(FIXTURE);
		assert.equal(info.page_count, 3);
		assert.equal(info.pages.length, 3);
		assert.equal(info.pages[0]!.page, 1);
		assert.ok(info.pages.every((p) => p.text_length > 0));
		assert.ok(info.mean_text_length > 0);
		// fixture has no images
		assert.ok(info.pages.every((p) => p.image_count === 0));
	});

	it("pdfExtract heads pages and honors the spec", async () => {
		const two = await pdfExtract(FIXTURE, "1-2");
		assert.match(two, /^--- Page 1 ---/);
		assert.match(two, /--- Page 2 ---/);
		assert.ok(!two.includes("--- Page 3 ---"), "page 3 not requested");
		assert.match(two, /Calculus/);
		const picks = await pdfExtract(FIXTURE, "1,3");
		assert.match(picks, /--- Page 1 ---/);
		assert.ok(!picks.includes("--- Page 2 ---"));
		assert.match(picks, /Chemistry/);
	});

	it("pdfSearch finds hits with page/line + context, literal and regex", async () => {
		const lit = await pdfSearch(FIXTURE, "force", { literal: true });
		assert.equal(lit.hits.length, 1);
		assert.equal(lit.hits[0]!.page, 2);
		assert.match(lit.hits[0]!.context, />>> /);
		// regex with case-insensitivity
		const re = await pdfSearch(FIXTURE, "H2O|water");
		assert.equal(re.hits.length, 1);
		assert.equal(re.hits[0]!.page, 3);
		// no-hit silence
		const none = await pdfSearch(FIXTURE, "zymurgy", { literal: true });
		assert.equal(none.hits.length, 0);
		// invalid regex throws the skill's error shape
		await assert.rejects(() => pdfSearch(FIXTURE, "([unclosed"), /Invalid regex/);
	});

	it("pdfExtract and pdfSearch see lines and separate words, not one glued string per page", async () => {
		const file = path.join(os.tmpdir(), `pdf-ops-lines-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf([{
			runs: [
				{ text: "Week 3 lecture", x: 72, y: 700, size: 20 },
				{ text: "Plants make sugar.", x: 72, y: 660 },
				{ text: "Animals eat plants.", x: 72, y: 600 },
			],
		}]));
		try {
			assert.equal(await pdfExtract(file, "1"), "--- Page 1 ---\n# Week 3 lecture\n\nPlants make sugar.\n\nAnimals eat plants.");
			const { hits } = await pdfSearch(file, "Animals", { literal: true, contextLines: 0 });
			assert.equal(hits.length, 1);
			assert.equal(hits[0]!.context, ">>> Animals eat plants.");
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("search retains repeated numeric margin statements and extraction preserves word breaks", async () => {
		const file = path.join(os.tmpdir(), `pdf-ops-preserved-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf([5, 10].map((dose) => ({ runs: [
			{ text: `Dose ${dose} mg`, x: 72, y: 730 },
			{ text: "A cognitive-", x: 72, y: 600 },
			{ text: "behavioral example", x: 72, y: 588 },
			{ text: "Dose 5 mg", x: 72, y: 500 },
		] }))));
		try {
			const text = await pdfExtract(file, "all");
			assert.match(text, /Dose 10 mg/);
			assert.match(text, /cognitive-\n\nbehavioral example/);
			const { hits } = await pdfSearch(file, "Dose 5 mg", { literal: true, contextLines: 0 });
			assert.deepEqual(hits.map((hit) => hit.page), [1, 1, 2]);
			assert.ok(hits.every((hit) => hit.context === ">>> Dose 5 mg"));
			assert.match(await pdfExtract(file, "1"), /Dose 5 mg/);
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("a heterogeneous-font page has identical search lines and selected/full extraction order", async () => {
		const file = path.join(os.tmpdir(), `pdf-ops-selection-${process.pid}.pdf`);
		fs.writeFileSync(file, tinyPdf([
			{ runs: Array.from({ length: 6 }, (_, i) => ({ text: `Ordinary prose line ${i} dominates the document's font statistics.`, x: 72, y: 700 - i * 12 })) },
			{ runs: [
				{ text: "Baseline", x: 72, y: 600, size: 24 },
				{ text: "Caveat", x: 72, y: 560, size: 24 },
				{ text: "Experimental conditions", x: 72, y: 720, size: 44 },
			] },
		]));
		try {
			const selected = await pdfExtract(file, "2");
			const full = await pdfExtract(file, "all");
			assert.equal(selected, `--- Page 2 ---\n${full.split("--- Page 2 ---\n")[1]}`);
			const { hits, pageTexts } = await pdfSearch(file, "Baseline", { literal: true, contextLines: 0 });
			assert.equal(hits.length, 1);
			assert.equal(hits[0]!.page, 2);
			assert.equal(hits[0]!.line, 3);
			assert.equal(selected.split("\n").slice(1)[hits[0]!.line - 1], "Baseline");
			assert.equal(selected, `--- Page 2 ---\n${pageTexts.get(2)}`);
		} finally {
			fs.rmSync(file, { force: true });
		}
	});

	it("pdfProbe accepts the fixture and rejects garbage", async () => {
		await pdfProbe(FIXTURE); // resolves
		const garbage = path.join(import.meta.dirname, "fixtures", "not-a-pdf.txt");
		await assert.rejects(() => pdfProbe(garbage));
	});

	it("parsePageSpec: all / ranges / lists / clamping", () => {
		assert.deepEqual(parsePageSpec("all", 3), [1, 2, 3]);
		assert.deepEqual(parsePageSpec("1-5", 3), [1, 2, 3]);
		assert.deepEqual(parsePageSpec("1,3,7", 3), [1, 3]);
		assert.deepEqual(parsePageSpec("3", 3), [3]);
		assert.deepEqual(parsePageSpec(" 2 , 1 ", 3), [1, 2]);
	});

	it("parsePageSpec accepts dash variants and reports what selects no page", async () => {
		for (const dash of ["-", "‐", "‑", "–", "—", "−"]) assert.deepEqual(parsePageSpec(`1 ${dash} 3`, 5), [1, 2, 3]);
		const ignored: string[] = [];
		assert.deepEqual(parsePageSpec("3,40,4-9,0,S. 2,5-4", 5, ignored), [3, 4, 5]);
		assert.deepEqual(ignored, [
			"40 (outside 1-5)", "6-9 (outside 1-5)", "0 (outside 1-5)", '"S. 2" (not a page or range)', '"5-4" (not a page or range)',
		]);
		assert.match(await pdfExtract(FIXTURE, "1,40"), /--- Page 1 ---[\s\S]*\[Ignored in page spec: 40 \(outside 1-3\)\]$/);
	});
});
