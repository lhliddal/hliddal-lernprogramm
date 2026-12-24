import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

it("reuses text by edition, checks chapter hashes and honours isolation", async t => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "pdf-source-")));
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
	const expected = "== Matrix exponential <sec:exp>\n$e^(A t)$";
	assert.deepEqual((await second.sections([1])).map(s => s.text), [expected]);
	const isolated = await pdfSource(file, 1, true);
	assert.equal(isolated.edition.text.size, 0);
	isolated.edition.text.set(1, page);
	assert.deepEqual(await isolated.sections([1]), []);
	writeFileSync(join(root, chapter), typ + " changed");
	assert.deepEqual(await second.sections([1]), []);
	const { subjectContext } = await import("../src/agent/subjects.ts");
	const { buildSubagentSteer } = await import("../src/core/contracts/jobs.ts");
	writeFileSync(join(root, "subjects.json"), JSON.stringify([{
		id: "control", title: "Control", semester: "HS 26", sources: [{ label: "ZSF", kind: "pdf", path: file }],
	}]));
	const report = (edition: string, path = file, brief = "Example") => buildSubagentSteer({ id: edition, kind: "pdf", toolCallId: edition }, {
		path, edition, question: "Section?", brief, pagesRead: [1], pagesConsulted: [1],
	});
	const old = report(first.stamp);
	assert.equal((await subjectContext("control", [old])).staleBriefs.size, 0);
	const backup = join(root, "lecture_classic.pdf");
	renameSync(file, backup);
	const other = report("variant", backup);
	const missing = await subjectContext("control", [old, other, report("failure", file, "PDF failed: missing")]);
	assert.match(missing.prompt, /nicht verfügbar/);
	assert.deepEqual([...missing.staleBriefs.keys()], [old.id, other.id], "unregistered documents are checked against their own edition too");
	const direct = {
		id: "direct", role: "toolResult" as const, toolName: "pdf", toolCallId: "read", isError: false, timestamp: 0, content: [],
		details: { action: "render", path: backup, edition: first.stamp, pagesRead: [1], pagesConsulted: [1],
			coverage: { total: 1, text: [], visual: [1], typst: [], partial: [], missingVisual: [] } },
	};
	assert.equal((await subjectContext(undefined, [direct])).staleBriefs.size, 0);
	const denied = await subjectContext(undefined, [direct], () => { throw new Error("not attached"); });
	assert.equal(denied.staleBriefs.get(direct.id), backup);
	writeFileSync(file, "changed");
	const changed = await subjectContext("control", [old]);
	assert.match(changed.prompt, /veraltet/);
	assert.equal(changed.staleBriefs.get(old.id), file);
	const fresh = report((await pdfSource(file, 1, false)).stamp, file, "New text");
	const updated = await subjectContext("control", [old, fresh]);
	assert.doesNotMatch(updated.prompt, /veraltet/);
	const { graphicSources } = await import("../src/agent/tools/jobs.ts");
	assert.equal(graphicSources([old], updated.refs).reports.size, 0);
	assert.equal(graphicSources([old, fresh], updated.refs).reports.get("@zsf"), "New text");
	assert.deepEqual([...updated.staleBriefs.keys()], [old.id]);
	await assert.rejects(second.remember(), /changed/);
	assert.equal((await pdfSource(file, 1, false)).edition.text.size, 0);
	assert.equal((await pdfSource(backup, 1, false)).edition.text.get(1), page);

	// A normally linked PDF discovers a valid Typst companion without asking
	// the learner to choose a technical source type in Settings.
	writeFileSync(file, pdf);
	writeFileSync(join(root, chapter), typ + "\n");
	mkdirSync(join(root, "build"));
	const companion = join(root, "build", "lecture.pdf.index.json");
	const index = {
		version: 1, pdf: hash(pdf), hashes: { [chapter]: hash(typ + "\n") },
		sections: [{ number: "2.4", tag: "<sec:exp>", title: "Matrix exponential", page: 1, keywords: [], file: chapter }],
	};
	writeFileSync(companion, JSON.stringify(index));
	assert.equal((await pdfSource(file, 1, true)).kind, undefined);
	const indexed = await pdfSource(file, 1, false);
	assert.equal(indexed.kind, "typst");
	assert.match(indexed.directory ?? "", /2\.4 Matrix exponential/);
	assert.deepEqual((await indexed.sections([1])).map(s => s.text), [expected]);
	writeFileSync(companion, JSON.stringify({ ...index, pdf: "outdated" }));
	assert.equal((await pdfSource(file, 1, false)).kind, "pdf");

	// A later, oversized section must win the notation budget even when
	// both pages have already been selected explicitly.
	const { createLocalPdfTool } = await import("../src/agent/tools/local-pdf.ts");
	const two = tinyPdf(["First", "Second"].map(text => ({ runs: [{ text, x: 30, y: 680 }] })));
	const filler = "A paragraph of technical prose.\n".repeat(300);
	const chapters = "== Unrelated <sec:first>\n" + filler + "== Energy <sec:target>\n" + filler + "Specific work: $E = F x$";
	writeFileSync(file, two);
	writeFileSync(join(root, chapter), chapters);
	writeFileSync(companion, JSON.stringify({
		version: 1, pdf: hash(two), hashes: { [chapter]: hash(chapters) },
		sections: [
			{ number: "2.1", tag: "<sec:first>", title: "Unrelated", page: 1, keywords: [], file: chapter },
			{ number: "2.2", tag: "<sec:target>", title: "Energy", page: 2, keywords: [], file: chapter },
		],
	}));
	const tool = createLocalPdfTool();
	const request = { path: file, action: "extract" as const, pages: "1-2", images: false };
	const general = await tool.execute("a", request);
	assert.match(JSON.stringify(general.content), /Multiple Typst sections available/);
	assert.doesNotMatch(JSON.stringify(general.content), /technical prose/);
	const focused = await tool.execute("b", { ...request, query: "Specific work" });
	assert.match(JSON.stringify(focused.content), /2\.2 Energy.*excerpt.*Specific work/);
	assert.doesNotMatch(JSON.stringify(focused.content), /Unrelated/);
	const both = await tool.execute("both", { ...request, queries: ["2.1", "2.2"], typst: true });
	assert.match(JSON.stringify(both.content), /2\.1 Unrelated.*2\.2 Energy/);
	const off = await tool.execute("c", { ...request, query: "Specific work", typst: false });
	assert.doesNotMatch(JSON.stringify(off.content), /Specific work/);
	writeFileSync(join(root, chapter), chapters + "updated");
	const stale = await tool.execute("d", { ...request, query: "Specific work", typst: true });
	assert.doesNotMatch(JSON.stringify(stale.content), /Specific work/);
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
