import assert from "node:assert/strict";
import { after, it } from "node:test";
import { POST } from "../app/api/graph/import/route.ts";
import { extraction, sourceDirectory } from "../src/server/index.ts";
import { ModelsNotConfiguredError, ProviderKeyMissingError } from "../src/core/settings.ts";
import { createExtractionPipeline, NotesImportError } from "../src/agent/subagents/extraction.ts";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { stores } from "../src/server/stores.ts";
import type { GraphStore } from "../src/core/ports.ts";
import type { GraphNode, GraphChain, NotesSource, SessionCheckpoint } from "../src/core/contracts.ts";
import { tinyPdf } from "./helpers/tiny-pdf.ts";
import { MAX_IMPORT_BODY_BYTES, MAX_IMPORT_BYTES } from "../lib/notes-import-limits.ts";

const original = extraction.importNotes;
after(() => { extraction.importNotes = original; });
function request(names: string[]) {
	const form = new FormData();
	for (const name of names) form.append("files", new File(["identical text"], name));
	return new Request("http://localhost/api/graph/import", { method: "POST", body: form });
}

it("rejects malformed options before admission and sends notes context separately from source text", async () => {
	const calls: unknown[] = [];
	extraction.importNotes = async input => { calls.push(input); return { nodes: 0 }; };
	for (const options of [{ thinkingLevel: "unknown" }, { model: {} }, { comment: 42 }, { comment: "  my notation  " }]) {
		const form = new FormData();
		form.set("options", JSON.stringify(options));
		form.append("files", new File(["notes"], "notes.md"));
		const response = await POST(new Request("http://localhost/api/graph/import", { method: "POST", body: form }));
		assert.equal(response.status, typeof options.comment === "string" ? 200 : 400);
	}
	assert.deepEqual(calls, [{ filePath: "notes.md", text: "notes", subject: undefined, comment: "my notation" }]);
});

it("route keeps three-worker batching, request positions and mixed per-file outcomes/config details", async () => {
	let active = 0;
	let peak = 0;
	const outcomeOf: Record<string, NotesImportError["outcome"]> = { "failed.md": "failed", "partial.md": "partial", "aborted.md": "aborted", "busy.md": "busy" };
	extraction.importNotes = async ({ filePath }) => {
		active++; peak = Math.max(peak, active);
		try {
			await new Promise((resolve) => setTimeout(resolve, filePath === "slow.md" ? 25 : 1));
			if (filePath === "models.md") throw new ModelsNotConfiguredError(["cheap"]);
			if (filePath === "key.md") throw new ProviderKeyMissingError("openai", ["cheap"]);
			if (filePath in outcomeOf) throw new NotesImportError(outcomeOf[filePath]!, { nodes: 2, chains: 1 }, `synthetic ${filePath}`);
			if (filePath === "unknown.md") throw new Error("synthetic unknown error");
			return { nodes: 0, chains: 0 };
		} finally { active--; }
	};
	const names = ["slow.md", "same.md", "same.md", "failed.md", "partial.md", "aborted.md", "busy.md", "models.md", "key.md", "unknown.md"];
	const response = await POST(request(names));
	assert.equal(response.status, 200);
	const { results } = await response.json();
	assert.equal(peak, 3);
	assert.notEqual(results[0].requestIndex, 0, "out-of-order completion remains supported");
	assert.equal(results.length, names.length);
	for (const [requestIndex, filePath] of names.entries()) {
		const result = results.find((r: { requestIndex: number }) => r.requestIndex === requestIndex);
		assert.equal(result.filePath, filePath);
		if (filePath in outcomeOf) {
			assert.equal(result.outcome, outcomeOf[filePath]);
			assert.equal(result.ok, false);
			assert.deepEqual(result.stats, { nodes: 2, chains: 1 });
		} else if (["slow.md", "same.md"].includes(filePath)) {
			assert.equal(result.outcome, "completed"); assert.equal(result.ok, true);
		} else { assert.equal(result.ok, false); assert.equal(result.outcome, "failed"); }
	}
	assert.deepEqual(results.find((r: { filePath: string }) => r.filePath === "models.md").missing, ["cheap"]);
	const key = results.find((r: { filePath: string }) => r.filePath === "key.md");
	assert.equal(key.code, "provider_key_missing"); assert.equal(key.provider, "openai"); assert.deepEqual(key.slots, ["cheap"]);
});

it("real route plus in-memory ledgers and faux stages reprocess identical imports for all four filename cases", async () => {
	const nodes: GraphNode[] = [];
	const chains: GraphChain[] = [];
	const relations: ReturnType<GraphStore["readRelations"]> = [];
	const checkpoints: SessionCheckpoint[] = [];
	const sources = new Map<string, NotesSource>();
	const graphStore: GraphStore = {
		appendNode: (node) => { nodes.push(node); }, readNodes: () => [...nodes],
		appendChain: (chain) => { chains.push(chain); }, readChains: () => [...chains],
		appendRelation: (relation) => { relations.push(relation); }, readRelations: () => [...relations],
		appendCheckpoint: (checkpoint) => { checkpoints.push(checkpoint); }, readCheckpoints: () => [...checkpoints],
		appendCoverage: () => {}, readCoverage: () => [],
		upsertSource: (source) => { sources.set(source.id, { ...source, extractions: sources.get(source.id)?.extractions ?? [] }); },
		readSources: () => [...sources.values()],
		deleteSources: (ids) => [...ids].reduce((count, id) => count + Number(sources.delete(id)), 0),
		appendSourceUsage: (id, usage) => { sources.get(id)!.extractions!.push(usage); },
		readPositions: () => ({}), writePositions: () => {}, rewriteLedgers: () => {},
	};
	let vision = true;
	let calls = 0;
	const imagePagePrompts: string[] = [];
	const pipeline = createExtractionPipeline({ chatStore: stores.chatStore, graphStore,
		engineFor: (role) => {
			const faux = createFauxCore({ models: [{ id: "vision", input: vision ? ["text", "image"] : ["text"] }] });
			faux.setResponses([(context) => {
				if (role === "extractor") {
					calls++;
					const user = context.messages.find(message => message.role === "user");
					if (user && Array.isArray(user.content) && user.content.some(part => part.type === "image" && part.data.length > 0)) {
						imagePagePrompts.push(user.content.filter(part => part.type === "text").map(part => part.text).join("\n"));
					}
				}
				return fauxAssistantMessage([fauxToolCall(role === "extractor" ? "submit_findings" : "submit_review", role === "extractor" ? {
					propositions: [{ id: "p1", name: "Synthetic import", statement: "Explicit notes imports process the whole file.", aliases: [] }], chains: [], relations: [],
				} : { links: [], relations: [] })], { stopReason: "toolUse" });
			}]);
			return { model: faux.getModel(), streamFn: faux.streamSimple };
		},
	});
	extraction.importNotes = pipeline.importNotes;
	const names = ["1.md", "1.1.md", "1 notes.md", "1.1 notes.md"];
	for (let pass = 0; pass < 2; pass++) {
		const response = await POST(request(names));
		const { results } = await response.json();
		assert.equal(results.length, 4);
		assert.ok(results.every((r: { ok: boolean; outcome: string }) => r.ok && r.outcome === "completed"));
	}
	assert.equal(calls, 8, "repeat identical imports execute real faux extractor calls");
	assert.equal(nodes.length, 8);
	assert.equal(sources.size, 4);
	assert.ok([...sources.values()].every((source) => source.extractions?.length === 2 && source.contentFp === undefined));

	const scan = await POST(upload([{ name: "vision.pdf", bytes: tinyPdf([{ image: true }, { image: true }]) }]));
	const { results } = await scan.json();
	assert.equal(results[0].outcome, "completed", JSON.stringify(results));
	assert.equal(imagePagePrompts.length, 2, "one original page image per extraction request");
	assert.match(imagePagePrompts[0]!, /original image for PDF page 1/);
	assert.match(imagePagePrompts[1]!, /original image for PDF page 2/);
	const source = [...sources.values()].find(s => s.filePath === "vision.pdf");
	assert.deepEqual(source?.sections?.visualPages, [1, 2]);
	vision = false;
	const refused = await POST(upload([{ name: "unsupported.pdf", bytes: tinyPdf([{ image: true }, { image: true }]) }]));
	const failure = (await refused.json()).results[0];
	assert.match(failure.error, /Bildunterstützung/);
	assert.equal(calls, 10);
	assert.equal(sources.size, 5);
});

it("route returns 400 without files", async () => {
	const response = await POST(request([]));
	assert.equal(response.status, 400);
	assert.deepEqual(await response.json(), { results: [], error: "Keine Dateien ausgewählt." });
});

function upload(files: { name: string; bytes: Uint8Array<ArrayBuffer> | string }[]) {
	const form = new FormData();
	for (const { name, bytes } of files) form.append("files", new File([bytes], name));
	return new Request("http://localhost/api/graph/import", { method: "POST", body: form });
}

it("adds original-page evidence for scans and leaves text notes alone", async () => {
	const received = new Map<string, { text: string; visual?: number[]; original?: string }>();
	extraction.importNotes = async ({ filePath, text, pdf }) => {
		received.set(filePath, { text, visual: pdf?.visualPages, original: pdf?.data });
		return { nodes: 1, chains: 0 };
	};
	const pdf = tinyPdf([{ image: true }, { runs: [{ text: "Week 3", x: 72, y: 700, size: 20 }, { text: "Plants make sugar.", x: 72, y: 660 }] }]);
	const response = await POST(upload([{ name: "lecture.pdf", bytes: pdf }, { name: "notes.md", bytes: "# plain notes" }]));
	const { results } = await response.json();
	assert.deepEqual(received.get("lecture.pdf"), {
		text: "--- Page 1 ---\n\n[Read the original page image.]\n\n--- Page 2 ---\n\n# Week 3\n\nPlants make sugar.",
		visual: [1], original: Buffer.from(pdf).toString("base64"),
	});
	assert.equal(received.get("notes.md")?.text, "# plain notes");
	assert.ok(results.every((r: { notice?: string }) => r.notice === undefined));
});

it("PDFs are known by their bytes, not their names", async () => {
	const received: string[] = [];
	extraction.importNotes = async ({ text }) => { received.push(text); return { nodes: 0, chains: 0 }; };
	const pdf = tinyPdf([{ runs: [{ text: "Inside a misnamed file", x: 72, y: 700 }] }]);
	await POST(upload([{ name: "renamed.txt", bytes: pdf }, { name: "fake.pdf", bytes: "just text" }]));
	assert.deepEqual(received.sort(), ["--- Page 1 ---\n\nInside a misnamed file", "just text"]);
});

it("all accepted text extensions preserve ordinary multilingual UTF-8 notes, including uppercase names", async () => {
	const received = new Map<string, string>();
	extraction.importNotes = async ({ filePath, text }) => { received.set(filePath, text); return { nodes: 0, chains: 0 }; };
	const text = "# Notes — café, Ελληνικά, 中文, 日本語 📚\r\n\t$\\alpha + \\beta$\n";
	const names = ["notes.TXT", "notes.MD", "notes.MARKDOWN", "notes.RST", "notes.ORG", "notes.ADOC", "notes.TEX"];
	const response = await POST(upload(names.map((name) => ({ name, bytes: text }))));
	assert.equal(response.status, 200);
	const { results } = await response.json();
	assert.equal(results.length, names.length);
	assert.ok(results.every((r: { ok: boolean; outcome: string }) => r.ok && r.outcome === "completed"));
	assert.equal(received.size, names.length);
	for (const name of names) assert.equal(received.get(name), text, name);
});

it("an off-list type and a non-text file are refused with a short message before registerImport or the pipeline", async () => {
	let imports = 0;
	const registered: string[] = [];
	extraction.importNotes = async () => { imports++; return { nodes: 0, chains: 0 }; };
	const realRegister = sourceDirectory.registerImport;
	sourceDirectory.registerImport = (filePath) => { registered.push(filePath); };
	try {
		const pdf = tinyPdf([{ runs: [{ text: "Slide text", x: 72, y: 700 }] }]);
		const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]);
		const { results } = await (await POST(upload([{ name: "deck.pptx", bytes: "plain words" }, { name: "slides.pptx", bytes: pdf }, { name: "notes.txt", bytes: zip }]))).json();
		assert.deepEqual(results.map((r: { filePath: string; ok: boolean; outcome: string; error: string }) => [r.filePath, r.ok, r.outcome, r.error]).sort(), [
			["deck.pptx", false, "failed", "Dateityp nicht unterstützt. Wähle eine Text-, Markdown- oder PDF-Datei."],
			["notes.txt", false, "failed", "Keine lesbare Textdatei. Exportiere die Datei als PDF oder UTF-8-Text."],
			["slides.pptx", false, "failed", "Dateityp nicht unterstützt. Wähle eine Text-, Markdown- oder PDF-Datei."],
		]);
		assert.equal(imports, 0); assert.deepEqual(registered, []);
	} finally { sourceDirectory.registerImport = realRegister; }
});

it("only a zero byte in the first 8 KiB makes a file not plain text", async () => {
	const received: string[] = [];
	extraction.importNotes = async ({ filePath }) => { received.push(filePath); return { nodes: 0, chains: 0 }; };
	const text = (nulAt: number) => { const bytes = new Uint8Array(8193).fill(0x61); bytes[nulAt] = 0; return bytes; };
	const { results } = await (await POST(upload([{ name: "inside.txt", bytes: text(8191) }, { name: "outside.txt", bytes: text(8192) }]))).json();
	const byName = (name: string) => results.find((r: { filePath: string }) => r.filePath === name);
	assert.equal(byName("inside.txt").error, "Keine lesbare Textdatei. Exportiere die Datei als PDF oder UTF-8-Text.");
	assert.equal(byName("outside.txt").outcome, "completed");
	assert.deepEqual(received, ["outside.txt"]);
});

it("a PDF is still converted when its bytes hold a zero byte", async () => {
	const received: string[] = [];
	extraction.importNotes = async ({ text }) => { received.push(text); return { nodes: 0, chains: 0 }; };
	const pdf = tinyPdf([{ runs: [{ text: "Binary header", x: 72, y: 700 }] }]);
	const response = await POST(upload([{ name: "binary.pdf", bytes: new Uint8Array([...pdf, 0]) }]));
	assert.equal((await response.json()).results[0].outcome, "completed");
	assert.deepEqual(received, ["--- Page 1 ---\n\nBinary header"]);
});

it("PDFs with nothing to import are refused before any model call", async () => {
	let calls = 0;
	extraction.importNotes = async () => { calls++; return { nodes: 0, chains: 0 }; };
	const response = await POST(upload([
		{ name: "blank.pdf", bytes: tinyPdf([{}]) },
		{ name: "broken.pdf", bytes: "%PDF-1.4\nnot really a pdf" },
		{ name: "huge.pdf", bytes: tinyPdf(Array.from({ length: 1001 }, () => ({}))) },
	]));
	const { results } = await response.json();
	assert.equal(calls, 0);
	const errorOf = (name: string) => results.find((r: { filePath: string }) => r.filePath === name);
	for (const [name, error] of [["blank.pdf", "Keine auswertbaren Inhalte im PDF gefunden."], ["broken.pdf", "PDF konnte nicht geöffnet werden. Prüfe, ob es beschädigt oder geschützt ist."], ["huge.pdf", "Teile das PDF in Dateien mit höchstens 1000 Seiten auf."]] as const) {
		assert.equal(errorOf(name).ok, false);
		assert.equal(errorOf(name).outcome, "failed");
		assert.equal(errorOf(name).error, error);
	}
});

it("selects mixed and scanned pages, and ignores blanks and plain text", async () => {
	const evidence = new Map<string, number[] | undefined>();
	extraction.importNotes = async ({ filePath, pdf }) => {
		evidence.set(filePath, pdf?.visualPages);
		return { nodes: 0, chains: 0 };
	};
	const text = { runs: [{ text: "Text page", x: 72, y: 600 }] };
	const response = await POST(upload([
		{ name: "mixed.pdf", bytes: tinyPdf([{ image: true }, {}, text, { ...text, image: true }]) },
		{ name: "text.pdf", bytes: tinyPdf([text]) },
		{ name: "scan.pdf", bytes: tinyPdf([{ image: "mask" }, { image: "inline" }]) },
	]));
	const { results } = await response.json();
	assert.deepEqual(evidence.get("mixed.pdf"), [1, 4]);
	assert.deepEqual(evidence.get("scan.pdf"), [1, 2]);
	assert.equal(evidence.get("text.pdf"), undefined);
	assert.ok(results.every((r: { ok: boolean; notice?: string }) => r.ok && !r.notice));
});

for (const split of [false, true]) it(`server refuses actual file bytes over 25 MiB (${split ? "aggregate" : "single file"}) before the pipeline`, async () => {
	let calls = 0;
	extraction.importNotes = async () => { calls++; return { nodes: 0, chains: 0 }; };
	const files = split
		? [{ name: "a.txt", bytes: new Uint8Array(MAX_IMPORT_BYTES / 2 + 1) }, { name: "b.txt", bytes: new Uint8Array(MAX_IMPORT_BYTES / 2) }]
		: [{ name: "a.txt", bytes: new Uint8Array(MAX_IMPORT_BYTES + 1) }];
	const req = upload(files);
	req.headers.set("content-length", "1"); // not a trustworthy bound
	const response = await POST(req);
	assert.equal(response.status, 413);
	assert.deepEqual(await response.json(), { results: [], error: "Die Datei überschreitet 25 MB. Teile sie vor dem Import auf." });
	assert.equal(calls, 0);
});

it("server accepts exactly 25 MiB of files with multipart overhead below 26 MiB", async () => {
	let received = 0;
	extraction.importNotes = async ({ text }) => { received = text.length; return { nodes: 0, chains: 0 }; };
	const response = await POST(upload([{ name: "boundary.txt", bytes: new Uint8Array(MAX_IMPORT_BYTES).fill(0x61) }]));
	assert.equal(response.status, 200);
	assert.equal(received, MAX_IMPORT_BYTES);
	assert.equal((await response.json()).results[0].outcome, "completed");
});

for (const declared of [undefined, "1"]) it(`server bounds streamed body bytes with ${declared ? "a misleading" : "no"} Content-Length and cancels oversize streams`, async () => {
	let calls = 0;
	let chunks = 0;
	let cancelled = false;
	extraction.importNotes = async () => { calls++; return { nodes: 0, chains: 0 }; };
	const body = new ReadableStream<Uint8Array>({
		pull(controller) { chunks++; controller.enqueue(new Uint8Array(1024 * 1024)); },
		cancel() { cancelled = true; },
	}, { highWaterMark: 0 });
	const req = new Request("http://localhost/api/graph/import", { method: "POST", body, duplex: "half",
		headers: { "content-type": "multipart/form-data; boundary=test", ...(declared ? { "content-length": declared } : {}) },
	} as RequestInit);
	const response = await POST(req);
	assert.equal(response.status, 413);
	assert.deepEqual(await response.json(), { results: [], error: "Upload zu gross. Wähle weniger Dateien aus." });
	assert.equal(chunks, MAX_IMPORT_BODY_BYTES / (1024 * 1024) + 1);
	assert.equal(cancelled, true);
	assert.equal(calls, 0);
});

it("oversized declared body is refused without reading it", async () => {
	let reads = 0;
	let cancelled = false;
	const req = new Request("http://localhost/api/graph/import", { method: "POST", duplex: "half",
		headers: { "content-length": String(MAX_IMPORT_BODY_BYTES + 1) },
		body: new ReadableStream({ pull() { reads++; }, cancel() { cancelled = true; } }, { highWaterMark: 0 }),
	} as RequestInit);
	const response = await POST(req);
	assert.equal(response.status, 413);
	assert.equal(reads, 0);
	assert.equal(cancelled, true);
});

it("malformed or proxy-truncated multipart is refused before any file enters the pipeline", async () => {
	let calls = 0;
	extraction.importNotes = async () => { calls++; return { nodes: 0, chains: 0 }; };
	const complete = upload([{ name: "first.md", bytes: "valid first file" }, { name: "second.md", bytes: "second file" }]);
	const bytes = new Uint8Array(await complete.arrayBuffer());
	for (const req of [
		new Request(complete.url, { method: "POST", body: bytes.slice(0, -20), headers: complete.headers }),
		new Request(complete.url, { method: "POST", body: "not multipart" }),
		new Request(complete.url, { method: "POST" }),
	]) {
		const response = await POST(req);
		assert.equal(response.status, 400);
		assert.deepEqual(await response.json(), { results: [], error: "Upload unvollständig. Wähle die Dateien erneut aus." });
	}
	assert.equal(calls, 0);
});
