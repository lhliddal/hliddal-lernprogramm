import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

it("reuses text by edition, checks chapter hashes and honours isolation", async t => {
	const root = mkdtempSync(join(tmpdir(), "pdf-source-"));
	const previous = process.env.LH_DATA_DIR;
	process.env.LH_DATA_DIR = root;
	t.after(() => {
		if (previous === undefined) delete process.env.LH_DATA_DIR;
		else process.env.LH_DATA_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	});
	const { pdfSource } = await import("../src/agent/subagents/pdf-source.ts");
	const { pdfSearch } = await import("../src/agent/subagents/pdf-ops.ts");
	const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
	const file = join(root, "lecture.pdf");
	const pdf = tinyPdf([{ runs: [{ text: "2.4. Matrix exponential", x: 30, y: 700, size: 12 }] }]);
	writeFileSync(file, pdf);
	mkdirSync(join(root, "chapters"));
	mkdirSync(join(root, "zsf-links"));
	const chapter = "chapters/02_response.typ";
	const typ = "== Matrix exponential <sec:exp>\n$e^(A t)$\n== Other\nUnrelated";
	writeFileSync(join(root, chapter), typ);
	writeFileSync(join(root, "zsf-links", hash(pdf) + ".json"), JSON.stringify({ [chapter]: hash(typ) }));
	const first = await pdfSource(file, 1, false);
	await pdfSearch(file, "Matrix", {}, first.edition);
	await first.remember();
	const second = await pdfSource(file, 1, false);
	const page = second.edition.text.get(1)!;
	assert.match(page, /Matrix exponential/);
	assert.deepEqual(await second.sections(page, "2.4"), ["== Matrix exponential <sec:exp>\n$e^(A t)$"]);
	const isolated = await pdfSource(file, 1, true);
	assert.equal(isolated.edition.text.size, 0);
	assert.deepEqual(await isolated.sections(page, "2.4"), []);
	writeFileSync(join(root, chapter), typ + " changed");
	assert.deepEqual(await second.sections(page, "2.4"), []);
	writeFileSync(file, "changed");
	await assert.rejects(second.remember(), /changed/);
	assert.equal((await pdfSource(file, 1, false)).edition.text.size, 0);
});

it("selects whole pressure blocks with exact keys and flags missing values", async () => {
	const { tableExcerpt } = await import("../src/agent/subagents/pdf-index.ts");
	const table = {
		page: 1, name: "Test", columns: ["p [bar]", "T [°C]"],
		rows: [["1.50", "120"], ["1.50", "160"], ["15", "300"]],
	};
	const excerpt = tableExcerpt(table, ["1,5", "3"]);
	assert.match(excerpt, /p \[bar\] \| T \[°C\]\n1\.50 \| 120\n1\.50 \| 160/);
	assert.doesNotMatch(excerpt, /300/);
	assert.match(excerpt, /No exact first-column match on this page for 3/);
});
