import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
	assert.match(String(await reader(id)), /Abschnitt 2 · Actual source wording\./);
	assert.equal(await reader(graph.nodes[1]!.id), undefined);
	stores.graphStore.upsertSource({ ...source, importedAt: "2026-01-02T00:00:00Z" });
	assert.equal(await importExcerptReader(graph)(id), undefined);
	stores.graphStore.upsertSource(source);
	captureImportExcerpts(source.id, source.importedAt, 2, "Actual source wording.", propositions, new Map([["p1", id]]));
	stores.graphStore.deleteSources(new Set([source.id]));
	stores.graphStore.upsertSource(source);
	assert.equal(await importExcerptReader(graph)(id), undefined);
});

test("continuation rejects a changed original with identical page text", async () => {
	const { noteSections } = await import("../src/agent/subagents/note-sections.ts");
	const { readNoteDocument } = await import("../src/server/note-document.ts");
	const bytes = tinyPdf([{ runs: [{ x: 45, y: 460, text: "Lecture" }] }]);
	const pdf = await readNoteDocument(bytes);
	assert.equal(pdf.kind, "notes");
	const source = { id: "src_123456789bbb", filePath: "lecture.pdf", importedAt: "2025-01-02T00:00:00Z",
		sections: { ...noteSections([pdf.text]), pdfDigest: pdf.pdfDigest } };
	assert.equal((await readNoteDocument(new Uint8Array([...bytes, 10]), undefined, source)).kind, "refused");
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

test("review sees a shared scan once even with no matching text and expires it on deletion", async () => {
	const { createFauxCore, fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
	const { reviewGraph } = await import("../src/agent/subagents/graph-review.ts");
	const source = { id: "src_123456789bbb", importedAt: "2026-01-03T00:00:00Z", filePath: "scan.pdf" };
	stores.graphStore.upsertSource(source);
	const propositions = ["Torque", "Moment"].map(name => ({ id: name, name, statement: name, aliases: [] }));
	const image = { page: 7, data: "YWJj", mimeType: "image/png" };
	mergeFindings(source.id, { propositions, chains: [] }, { links: [] }, stores, {
		foldedAt: source.importedAt, notesPart: 1,
		onNotesMerged: resolved => captureImportExcerpts(source.id, source.importedAt, 1, "", propositions, resolved, image),
	});
	const nodes = getGraph(stores.graphStore).nodes.filter(n => n.provenance.some(pt => pt.chatId === source.id));
	assert.equal(nodes.length, 2);
	const graph = { ...getGraph(stores.graphStore), nodes };
	const excerpt = importExcerptReader(graph);
	const entry = await excerpt(nodes[0]!.id);
	assert.ok(entry && typeof entry !== "string");
	const faux = createFauxCore({ models: [{ id: "vision", input: ["text", "image"] }] });
	let checked = false;
	faux.setResponses([context => {
		const content = context.messages.find(m => m.role === "user")?.content;
		assert.ok(Array.isArray(content));
		assert.deepEqual(content.filter(p => p.type === "image"), [{ type: "image", data: image.data, mimeType: image.mimeType }]);
		const text = content.find(p => p.type === "text")!.text;
		assert.deepEqual(JSON.parse(text).pages, [{ sourcePage: source.id + "/7", ids: nodes.map(n => n.id) }]);
		checked = true;
		return fauxAssistantMessage([fauxToolCall("submit_review", {})], { stopReason: "toolUse" });
	}]);
	await reviewGraph({ graph, clusters: [], level: "deep", engine: { model: faux.getModel(), streamFn: faux.streamSimple },
		signal: new AbortController().signal, excerpt, onProgress() {} });
	assert.ok(checked);
	stores.graphStore.deleteSources(new Set([source.id]));
	await assert.rejects(entry.load());
});
