import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";
import { waterPdfDigest } from "../scripts/lib/water-tables.ts";

// Opt in with an absolute path to the reviewed local PDF and Poppler on PATH.
const original = process.env.LH_TEST_WATER_PDF;

it("prepares all six Moran tables from the original edition", {
	skip: original ? false : "set LH_TEST_WATER_PDF to the reviewed local PDF",
}, async t => {
	const data = await mkdtemp(join(tmpdir(), "prepare-water-tables-"));
	t.after(() => rm(data, { recursive: true, force: true }));
	await writeFile(join(data, "subjects.json"), JSON.stringify([{
		id: "thermo",
		title: "Thermodynamik",
		semester: "Test",
		sources: [{ kind: "tables", label: "Wasser", path: resolve(original!) }],
	}]));
	execFileSync(process.execPath, ["--import", "tsx", "scripts/prepare-subjects.mts"], {
		env: { ...process.env, LH_DATA_DIR: data },
	});

	const copy = JSON.parse(await readFile(join(data, "subject-copies", waterPdfDigest + ".json"), "utf8")) as {
		version: number;
		pages: Record<string, string>;
		tables: { page: number; name: string; columns: string[]; rows: string[][] }[];
	};
	assert.equal(copy.version, 2);
	assert.deepEqual(copy.tables.map(t => [t.page, t.name.split(" ")[0], t.rows.length]), [
		[3, "A-1", 27], [4, "A-2", 35], [5, "A-2", 35], [6, "A-3", 40], [7, "A-3", 10],
		[8, "A-4", 71], [9, "A-4", 72], [10, "A-4", 70], [11, "A-4", 65], [12, "A-5", 66], [13, "A-6", 22],
	]);
	const table = (page: number) => copy.tables.find(t => t.page === page)!;
	assert.equal(table(5).name, "A-2 Properties of Saturated Water (Liquid–Vapor): Temperature Table");
	const row = (page: number, first: string, second?: string) =>
		table(page).rows.find(r => r[0] === first && (second === undefined || r[1] === second));

	assert.deepEqual(row(3, "Water"), ["Water", "H2O", "18.02", "647.3", "220.9", "0.233"]);
	assert.deepEqual(row(3, "Carbon")?.slice(-3), ["—", "—", "—"]);
	assert.match(copy.pages[3]!, /Sources: Adapted/);
	assert.deepEqual(table(5).columns.slice(0, 3), ["T [°C]", "p [bar]", "vf × 10³ [m³/kg]"]);
	assert.deepEqual(row(5, "100")?.slice(6, 9), ["419.04", "2257.0", "2676.1"]);
	assert.deepEqual(table(6).columns.slice(0, 2), ["p [bar]", "T [°C]"]);
	assert.deepEqual(row(6, "1.00")?.slice(0, 4), ["1.00", "99.63", "1.0432", "1.694"]);

	assert.deepEqual(table(8).columns.slice(0, 3), ["p [bar]", "T [°C]", "v [m³/kg]"]);
	assert.deepEqual(row(8, "1.5", "120"), ["1.5", "120", "1.188", "2533.3", "2711.4", "7.2693", "—"]);
	assert.equal(row(8, "3.0", "120"), undefined);
	assert.deepEqual(row(8, "3.0", "133.55"), ["3.0", "133.55", "0.606", "2543.6", "2725.3", "6.9919", "Sat."]);
	assert.equal(table(11).rows.find(r => r[0] === "240" && r.at(-1) === "Sat."), undefined);
	assert.deepEqual(row(11, "240", "400"), ["240", "400", "0.00673", "2477.8", "2639.4", "5.2393", "—"]);

	assert.equal(table(12).columns[2], "v × 10³ [m³/kg]");
	assert.deepEqual(row(12, "100", "100"), ["100", "100", "1.0385", "416.12", "426.50", "1.2992", "—"]);
	assert.match(copy.pages[12]!, /v = \(table value\)\/1000/);
	assert.match(copy.pages[12]!, /1 bar = 0\.1 MPa\s+= 100 kPa/);

	assert.deepEqual(table(13).columns.slice(0, 3), ["T [°C]", "p [kPa]", "vi × 10³ [m³/kg]"]);
	assert.deepEqual(row(13, "-20"), [
		"-20", ".1035", "1.0874", "1128.6", "-374.03", "2721.6", "2347.5",
		"-374.03", "2838.4", "2464.3", "-1.377", "11.212", "9.835",
	]);
	assert.doesNotMatch(copy.pages[13]!, /^220 \.1035/m);
	for (const { page, columns, rows } of copy.tables) {
		const lines = new Set(copy.pages[page]!.split("\n"));
		assert.ok(lines.has(columns.join(" | ")), `header on page ${page}`);
		assert.ok(rows.every(r => lines.has(r.join(" | "))), `rows on page ${page}`);
	}
});
