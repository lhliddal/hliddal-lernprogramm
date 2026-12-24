import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

test("registered PDF text, headings and nested destinations survive a cold read without indexing attachments", async t => {
	const root = await realpath(await mkdtemp(join(tmpdir(), "pdf-index-")));
	const previous = process.env.LH_DATA_DIR;
	process.env.LH_DATA_DIR = root;
	t.after(async () => {
		if (previous === undefined) delete process.env.LH_DATA_DIR;
		else process.env.LH_DATA_DIR = previous;
		await rm(root, { recursive: true, force: true });
	});
	const { pdfSource } = await import("../src/agent/subagents/pdf-source.ts");
	const { openPdfBytes } = await import("../src/agent/subagents/pdf-ops.ts");
	const { digest } = await import("../src/agent/subjects.ts");
	const path = join(root, "lecture.pdf");
	const bytes = tinyPdf([
		{ runs: [{ text: "Foundations", x: 30, y: 680, size: 20 }, { text: "Momentum", x: 30, y: 600 }] },
		{ runs: [{ text: "2. Energy", x: 30, y: 680 }] },
		{ image: true },
	]);
	await writeFile(path, bytes);
	const key = digest(bytes);
	const dir = join(root, "subject-copies");
	const file = join(dir, key + ".json");
	const { doc, task } = await openPdfBytes(new Uint8Array(bytes));
	t.after(() => task.destroy());
	const load = (isolated = false) => pdfSource(path, doc.numPages, isolated, "", key, doc);
	const [first, second, isolated] = await Promise.all([load(), load(), load(true)]);
	first.edition.text.set(1, "Foundations");
	second.edition.text.set(2, "2. Energy");
	isolated.edition.text.set(3, "Private");
	await Promise.all([first.remember(), second.remember(), isolated.remember()]);
	assert.deepEqual([...(await load()).edition.text.keys()].sort(), [1, 2]);
	await writeFile(join(root, "subjects.json"), JSON.stringify([{
		id: "course", title: "Course", semester: "", sources: [{ label: "Notes", path, kind: "pdf" }],
	}]));
	await load(true);
	await assert.rejects(stat(dir), { code: "ENOENT" });

	// Named destinations and explicit page references resolve through PDF.js.
	const ref = (await doc.getPage(2)).ref;
	doc.getDestination = async name => name === "topic" ? [ref] : null;
	doc.getOutline = async () => [{
		title: "Chapter", dest: [0], items: [
			{ title: "Heat", dest: "topic", items: [] },
			{ title: "Unknown", dest: "unresolved", items: [] },
		],
	}] as never;
	const indexed = await load();
	assert.match(indexed.directory ?? "", /^p1-3 Chapter\n  p2-3 Heat/);
	assert.ok(indexed.headings.some(h => h.title === "Foundations" && h.page === 1));
	assert.ok(indexed.headings.some(h => h.title === "2. Energy" && h.page === 2));
	assert.ok(!indexed.headings.some(h => h.title === "Unknown"));
	assert.equal(indexed.edition.text.get(3), "");
	// No PDF.js document or remembered session on this path. Only disk can supply the text.
	const fresh = await pdfSource(path, 3, false);
	assert.deepEqual(fresh.edition.text, indexed.edition.text);
	assert.deepEqual(fresh.headings, indexed.headings);
	assert.equal((await load(true)).edition.text.size, 0);

	await writeFile(file, "{broken");
	assert.match((await load()).edition.text.get(1)!, /Momentum/);
	assert.equal(JSON.parse(await readFile(file, "utf8")).pdf, key);
	await rm(dir, { recursive: true });
	await writeFile(dir, "cannot create the cache directory");
	assert.match((await load()).edition.text.get(1)!, /Momentum/);
});
