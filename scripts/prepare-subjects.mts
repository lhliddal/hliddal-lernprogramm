// Offline, opt-in. No model calls or original document changes.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PATHS } from "../config.ts";
import { subjects, digest } from "../src/agent/subjects.ts";
import { pdfInfo, pageTextsFor } from "../src/agent/subagents/pdf-ops.ts";
import { setFileAccessPolicy } from "../src/agent/tools/file-access.ts";
import { resolveSourcePath } from "../src/agent/tools/fs-shared.ts";
import { fileAccessPolicy } from "../src/server/file-access.ts";
import { prepareWaterTables, waterPdfDigest } from "./lib/water-tables.ts";

if (!process.env.LH_DATA_DIR) throw Error("Set LH_DATA_DIR to the local profile's data directory");
setFileAccessPolicy(fileAccessPolicy);
const dir = join(PATHS.data, "subject-copies");
await mkdir(dir, { recursive: true, mode: 0o700 });

for (const { sources } of await subjects()) for (const { kind, label, path } of sources) {
	if (kind !== "pdf" && kind !== "tables") continue;
	const file = resolveSourcePath(path);
	const pdf = digest(await readFile(file));
	const info = await pdfInfo(file);
	const pageTexts = await pageTextsFor(file);
	const { pages, tables } = pdf === waterPdfDigest
		? prepareWaterTables(pageTexts, execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }).split("\f"))
		: { pages: pageTexts, tables: [] };
	if (pdf !== digest(await readFile(file))) throw Error("PDF changed during preparation");
	const dest = join(dir, pdf + ".json");
	const pending = dest + "." + process.pid + ".tmp";
	try {
		await writeFile(pending, JSON.stringify({ version: 2, pdf, info: { ...info, path: "" }, pages: Object.fromEntries(pages), tables }), { mode: 0o600 });
		await rename(pending, dest);
	} finally {
		await rm(pending, { force: true });
	}
	console.log(label, pages.size, "pages,", tables.reduce((n, t) => n + t.rows.length, 0), "verified rows");
}
