// Optional offline rebuild. Only the reviewed water tables need Poppler.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { subjects, digest } from "../src/agent/subjects.ts";
import { indexPdf, writeCopy } from "../src/agent/subagents/pdf-index.ts";
import { openPdfBytes } from "../src/agent/subagents/pdf-ops.ts";
import { setFileAccessPolicy } from "../src/agent/tools/file-access.ts";
import { resolveSourcePath } from "../src/agent/tools/fs-shared.ts";
import { fileAccessPolicy } from "../src/server/file-access.ts";
import { prepareWaterTables, waterPdfDigest } from "./lib/water-tables.ts";

if (!process.env.LH_DATA_DIR) throw Error("Set LH_DATA_DIR to the local profile's data directory");
setFileAccessPolicy(fileAccessPolicy);

for (const { sources } of await subjects()) for (const { label, path } of sources) {
	const file = resolveSourcePath(path);
	const bytes = await readFile(file);
	const pdf = digest(bytes);
	const { doc, task } = await openPdfBytes(new Uint8Array(bytes));
	try {
		const copy = await indexPdf(doc);
		if (pdf === waterPdfDigest) {
			const layout = execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }).split("\f");
			const { pages, tables } = prepareWaterTables(copy.text, layout);
			copy.text = pages;
			copy.tables = tables;
		}
		if (pdf !== digest(await readFile(resolveSourcePath(path)))) throw Error("PDF changed during preparation");
		await writeCopy(pdf, copy);
		console.log(label, copy.text.size, "pages,", copy.tables.reduce((n, t) => n + t.rows.length, 0), "verified rows");
	} finally { await task.destroy(); }
}
