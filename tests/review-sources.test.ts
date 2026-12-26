import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

const root = mkdtempSync(join(tmpdir(), "lh-review-sources-"));
process.env.HOME = root;
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = join(root, "auth.json");
after(() => rmSync(root, { force: true, recursive: true }));

const { stores } = await import("../src/server/stores.ts");
const { mergeFindings, getGraph } = await import("../src/core/graph.ts");
const { captureImportExcerpts, importExcerptReader } = await import("../src/server/review-sources.ts");

test("review excerpts come from the committed import part and expire on reimport or deletion", async () => {
	const source = { id: "src_123456789abc", importedAt: "2026-01-01T00:00:00Z", filePath: "file.md" };
	const propositions = [
		{ id: "p1", name: "First", statement: "Paraphrase", aliases: ["source wording"] },
		{ id: "p2", name: "Absent", statement: "Unrelated", aliases: [] },
	];
	stores.graphStore.upsertSource(source);
	mergeFindings(source.id, { propositions, chains: [] }, { links: [] }, stores, {
		foldedAt: source.importedAt, notesPart: 2,
		onNotesMerged: resolved => captureImportExcerpts(source.id, source.importedAt, 2, "Actual source wording.", propositions, resolved),
	});
	const graph = getGraph(stores.graphStore);
	const id = graph.nodes[0]!.id;
	const reader = importExcerptReader(graph);
	assert.match((await reader(id))!, /Abschnitt 2 · Actual source wording\./);
	assert.equal(await reader(graph.nodes[1]!.id), undefined);
	stores.graphStore.upsertSource({ ...source, importedAt: "2026-01-02T00:00:00Z" });
	assert.equal(await importExcerptReader(graph)(id), undefined);
	stores.graphStore.upsertSource(source);
	captureImportExcerpts(source.id, source.importedAt, 2, "Actual source wording.", propositions, new Map([["p1", id]]));
	stores.graphStore.deleteSources(new Set([source.id]));
	stores.graphStore.upsertSource(source);
	assert.equal(await importExcerptReader(graph)(id), undefined);
});

test("older imports require a registered, version-matched original and one committed passage", async () => {
	const { noteSourceId, noteSections } = await import("../src/agent/subagents/note-sections.ts");
	const { digest, subjectCatalogPath } = await import("../src/agent/subjects.ts");
	const { writeCopy } = await import("../src/agent/subagents/pdf-index.ts");
	const { readNoteDocument } = await import("../src/server/note-document.ts");
	const path = join(root, "lecture.pdf");
	const bytes = tinyPdf([{ runs: [{ x: 45, y: 460, text: "Unique passage with repeated term and repeated term." }] }]);
	writeFileSync(path, bytes);
	const pdf = await readNoteDocument(bytes.slice());
	assert.equal(pdf.kind, "notes");
	assert.equal(pdf.pdfDigest, digest(bytes));
	const text = pdf.text;
	const filePath = "course/lecture.pdf";
	const source = { id: noteSourceId(filePath), importedAt: "2025-01-02T00:00:00Z", filePath, subject: "math", sections: noteSections([text]) };
	stores.graphStore.upsertSource(source);
	const propositions = [
		{ id: "p1", name: "Alias", statement: "Paraphrase", aliases: ["Unique passage"] },
		{ id: "p2", name: "Other", statement: "Unrelated", aliases: ["repeated term"] },
	];
	mergeFindings(source.id, { propositions, chains: [] }, { links: [] }, stores, { foldedAt: source.importedAt, notesPart: 1 });
	const graph = getGraph(stores.graphStore);
	const id = graph.nodes.find(n => n.name === "Alias")!.id;
	const catalog = (...paths: string[]) => writeFileSync(subjectCatalogPath, JSON.stringify([
		{ id: "math", title: "Math", semester: "", sources: paths.map(path => ({ path, kind: "pdf", label: "Lecture" })) },
	]));
	assert.equal(await importExcerptReader(graph)(id), undefined);
	catalog(path, join(root, "other", "lecture.pdf"));
	assert.equal(await importExcerptReader(graph)(id), undefined);
	catalog(path);
	const reader = importExcerptReader(graph);
	assert.match((await reader(id))!, /Abschnitt 1 .*Unique passage/);
	assert.equal(await reader(graph.nodes.find(n => n.name === "Other")!.id), undefined);
	// A PDF with unchanged extracted text but changed graphics is a different edition.
	const versioned = { ...source, sections: { ...source.sections, pdfDigest: pdf.pdfDigest } };
	const changed = new Uint8Array([...bytes, 10]);
	assert.equal((await readNoteDocument(changed, undefined, versioned)).kind, "refused");
	// A stale copy must not substitute a different version for the registered original.
	await writeCopy(digest(bytes), { text: new Map([[1, "Unique passage with wrong evidence."]]), headings: [], tables: [], outline: [] });
	assert.match((await importExcerptReader(graph)(id))!, /Unique passage with repeated/);
	writeFileSync(path, tinyPdf([{ runs: [{ x: 45, y: 460, text: "Unique passage in changed source." }] }]));
	assert.equal(await importExcerptReader(graph)(id), undefined);
	writeFileSync(path, bytes);
	stores.graphStore.upsertSource({ ...source, importedAt: "2025-01-03T00:00:00Z" });
	assert.equal(await importExcerptReader(graph)(id), undefined);
});

test("recovery uses the original chunk budget and verifies exact section boundaries", async () => {
	const { noteSections } = await import("../src/agent/subagents/note-sections.ts");
	const { readNoteDocument } = await import("../src/server/note-document.ts");
	const chunks = ["First block", "Second block"];
	const source = { id: "src_123456789abc", importedAt: "2026-01-01", filePath: "file.md", sections: { ...noteSections(chunks), budget: 3 } };
	const bytes = new TextEncoder().encode(chunks.join("\n"));
	const recovered = await readNoteDocument(bytes, undefined, source);
	assert.equal(recovered.kind, "notes");
	assert.deepEqual(recovered.chunks, chunks);
	source.sections.budget = 100;
	assert.equal((await readNoteDocument(bytes, undefined, source)).kind, "refused");
});
