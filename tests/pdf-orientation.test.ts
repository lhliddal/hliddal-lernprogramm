import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

test("the prepared orientation uses the current edition and labels section anchors separately from exact pages", async t => {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "pdf-orientation-")));
	const previous = process.env.LH_DATA_DIR;
	process.env.LH_DATA_DIR = dir;
	t.after(async () => {
		if (previous === undefined) delete process.env.LH_DATA_DIR;
		else process.env.LH_DATA_DIR = previous;
		await rm(dir, { recursive: true, force: true });
	});
	const { prepareRegisteredPdf } = await import("../src/agent/subagents/pdf-source.ts");
	const file = join(dir, "current.pdf");
	const source = { kind: "pdf" as const, label: "ZSF", path: file };
	const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
	const bytes = tinyPdf([
		{ runs: [{ text: "1. Grundlagen", x: 30, y: 700, size: 18 }, { text: "P steht fuer die Leistung", x: 30, y: 600 }] },
		{ runs: [{ text: "2. Energie", x: 30, y: 700, size: 18 }, { text: "E = P t", x: 30, y: 600 }] },
	]);
	await writeFile(file, bytes);
	const plain = await prepareRegisteredPdf(source);
	assert.equal(plain.digest, sha(bytes));
	assert.equal(plain.kind, "PDF");
	assert.match(plain.orientation, /S\. 1 · 1\. Grundlagen/);
	assert.match(plain.orientation, /S\. 2 · E = P t/);

	const name = "chapters/01_basis.typ";
	const chapter = "== Vorzeichen <sec:sign>\n$x$ bezeichnet die Auslenkung.\n$ E_(pot) = k x^2 / 2 $";
	await mkdir(join(dir, "chapters"));
	await writeFile(join(dir, name), chapter);
	await mkdir(join(dir, "build"));
	await writeFile(join(dir, "build/current.pdf.index.json"), JSON.stringify({
		version: 1, pdf: sha(bytes), hashes: { [name]: sha(chapter) },
		sections: [{ page: 1, number: "1", title: "Vorzeichen", tag: "<sec:sign>", file: name, keywords: ["Notation"] }],
	}));
	await mkdir(join(dir, "subject-copies"));
	await writeFile(join(dir, "subject-copies", sha(bytes) + ".json"), JSON.stringify({
		version: 2, pdf: sha(bytes), info: { page_count: 2, pages: [{ page: 1 }, { page: 2 }] },
		pages: { 1: "Vorzeichen", 2: "Ausgabe der Energie" }, tables: [{ page: 2, name: "Energien", columns: ["P [W]", "E [J]"], rows: [] }],
	}));
	const indexed = await prepareRegisteredPdf(source);
	assert.equal(indexed.kind, "Index und Lesekopie");
	assert.match(indexed.orientation, /Abschnitt ab S\. 1, Typst · \$ E_\(pot\) = k x\^2 \/ 2 \$/);
	assert.match(indexed.orientation, /\$x\$ bezeichnet die Auslenkung/);
	assert.match(indexed.orientation, /S\. 2 · P \[W\] \| E \[J\]/);

	await writeFile(join(dir, name), chapter.replace("k x^2", "outdated"));
	assert.doesNotMatch((await prepareRegisteredPdf(source)).orientation, /E_\(pot\)|outdated/);
	const replacement = tinyPdf([{ image: true }]);
	await writeFile(file, replacement);
	const scanned = await prepareRegisteredPdf(source);
	assert.equal(scanned.readable, false);
	assert.equal(scanned.limitation, "kein lesbarer Text");
	assert.equal(scanned.digest, sha(replacement));
	assert.equal(scanned.kind, "PDF");
	assert.match(scanned.orientation, /Keine eindeutige Notation/);
	assert.doesNotMatch(scanned.orientation, /Vorzeichen|E \[J\]/);
});
