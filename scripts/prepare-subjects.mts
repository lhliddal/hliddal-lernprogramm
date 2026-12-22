// Offline, opt-in. No model calls or original document changes.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PATHS } from "../config.ts";
import { subjects, digest } from "../src/agent/subjects.ts";
import { pdfInfo, pageTextsFor } from "../src/agent/subagents/pdf-ops.ts";
import { setFileAccessPolicy } from "../src/agent/tools/file-access.ts";
import { resolveSourcePath } from "../src/agent/tools/fs-shared.ts";
import { fileAccessPolicy } from "../src/server/file-access.ts";

if (!process.env.LH_DATA_DIR) throw Error("Set LH_DATA_DIR to the local profile's data directory");
setFileAccessPolicy(fileAccessPolicy);
const dir = join(PATHS.data, "subject-copies");
await mkdir(dir, { recursive: true, mode: 0o700 });

// Only apply a reviewed schema to its exact edition. Other tables retain their original page layout.
function water(file: string, page: number, text: string) {
	const number = page <= 5 ? "A-2" : "A-3";
	const rows = (raw: string) => raw.split("\n").map(line => line.trim().split(/\s+/))
		.filter(row => row.length === 12 && row[0] === row[11] && row.every(v => /^[\d.]+$/.test(v) && Number.isFinite(Number(v))));
	const reference = execFileSync("pdftotext", ["-layout", "-f", String(page), "-l", String(page), file, "-"], { encoding: "utf8" });
	const values = rows(text);
	if (!reference.includes("TABLE " + number) || values.length !== [35, 35, 40, 10][page-4] ||
		JSON.stringify(values) !== JSON.stringify(rows(reference))) throw Error("Check saturation table on page " + page);
	const axes = ["T [°C]", "p [bar]"];
	return { page, name: "H2O saturated " + number,
		columns: [...(number === "A-2" ? axes : axes.reverse()), "vf × 10³ [m³/kg]", "vg [m³/kg]", "uf [kJ/kg]", "ug [kJ/kg]",
			"hf [kJ/kg]", "hfg [kJ/kg]", "hg [kJ/kg]", "sf [kJ/(kg·K)]", "sg [kJ/(kg·K)]"],
		rows: values.map(row => row.slice(0, -1)) };
}

for (const { sources } of await subjects()) for (const { kind, label, path } of sources) {
	if (kind !== "pdf" && kind !== "tables") continue;
	const file = resolveSourcePath(path);
	const pdf = digest(await readFile(file));
	const info = await pdfInfo(file);
	const pageTexts = await pageTextsFor(file);
	const tables = [];
	if (pdf === "815bbfb375351695f22903d1ef101f49a857ac0a6f0b7bc1d4232bee9d420b02") {
		for (const page of [4, 5, 6, 7]) tables.push(water(file, page, pageTexts.get(page)!));
	}
	if (pdf !== digest(await readFile(file))) throw Error("PDF changed during preparation");
	const dest = join(dir, pdf + ".json");
	await writeFile(dest + ".tmp", JSON.stringify({ version: 1, pdf, info: { ...info, path: "" }, pages: Object.fromEntries(pageTexts), tables }), { mode: 0o600 });
	await rename(dest + ".tmp", dest);
	console.log(label, pageTexts.size, "pages,", tables.reduce((n, t) => n + t.rows.length, 0), "verified rows");
}
