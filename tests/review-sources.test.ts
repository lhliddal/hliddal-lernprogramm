import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "lh-review-sources-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = join(root, "auth.json");
after(() => rmSync(root, { force: true, recursive: true }));

const { stores } = await import("../src/server/stores.ts");
const { mergeFindings, getGraph } = await import("../src/core/graph.ts");
const { captureImportExcerpts, importExcerptReader } = await import("../src/server/review-sources.ts");

test("review excerpts come from the committed import part and expire on reimport or deletion", () => {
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
	assert.match(reader(id)!, /Abschnitt 2 · Actual source wording\./);
	assert.equal(reader(graph.nodes[1]!.id), undefined);
	stores.graphStore.upsertSource({ ...source, importedAt: "2026-01-02T00:00:00Z" });
	assert.equal(importExcerptReader(graph)(id), undefined);
	stores.graphStore.upsertSource(source);
	captureImportExcerpts(source.id, source.importedAt, 2, "Actual source wording.", propositions, new Map([["p1", id]]));
	stores.graphStore.deleteSources(new Set([source.id]));
	stores.graphStore.upsertSource(source);
	assert.equal(importExcerptReader(graph)(id), undefined);
});
