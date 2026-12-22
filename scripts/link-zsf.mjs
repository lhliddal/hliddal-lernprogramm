// Run only for a trusted local ZSF checkout. No compiler runs inside the app.
import { indexPdf } from "./zsf-index.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";

const pdf = resolve(process.argv[2]);
const root = dirname(pdf);
const data = process.env.LH_DATA_DIR;
if (!data) throw Error("Set LH_DATA_DIR to the target LearnHarness profile data directory");
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const key = digest(pdf);
const sources = () => Object.fromEntries([...readFileSync(join(root, "main.typ"), "utf8")
	.matchAll(/^#include "(chapters\/[\w-]+\.typ)"/gm)].map(([, name]) => [name, digest(join(root, name))]));
const chapters = sources();
if (!Object.keys(chapters).length) throw Error("No chapter includes");
const metadata = file => execFileSync("pdfinfo", ["-isodates", file], { encoding: "utf8" });
const info = metadata(pdf);
const [, release, build] = info.match(/release-id:([^,]+), build-id:([^,\s]+)/) ?? [];
if (!release || !build) throw Error("Missing build metadata");
const count = text => Number(text.match(/^Pages:\s+(\d+)/m)?.[1]);
const timestamp = info.match(/^CreationDate:\s+(\S+)/m)?.[1]?.replace(/([+-]\d{2})$/, "$1:00");
if (!timestamp || !Number.isFinite(Date.parse(timestamp)) || !count(info)) throw Error("Invalid PDF metadata");
const temp = mkdtempSync(join(tmpdir(), "ilm-verify-"));
try {
	const compiled = join(temp, "check.pdf");
	const args = ["compile", "main.typ", compiled, "--package-path", "vendor/packages", "--ignore-system-fonts",
		"--creation-timestamp", String(Date.parse(timestamp) / 1000),
		"--input", "release="+release, "--input", "build="+build];
	if (basename(pdf).endsWith("_classic.pdf")) args.push("--input", "style=classic");
	if (basename(pdf).endsWith("_plot.pdf")) args.push("--input", "ink=off");
	const env = {...process.env, TYPST_FONT_PATHS: join(root,"vendor/packages/local/zsf/0.1.0/fonts")};
	execFileSync("typst", args, {cwd: root, env});
	if (count(info) !== count(metadata(compiled))) throw Error("Page count differs");
	const page = (file, n) => execFileSync("pdftoppm", ["-r","150","-f",String(n),"-singlefile",file], {maxBuffer: 64*1024*1024});
	for (let n = 1; n <= count(info); n++) {
		if (!page(pdf, n).equals(page(compiled, n))) throw Error("Different rendering on page "+n);
	}
	if (key !== digest(pdf) || JSON.stringify(chapters) !== JSON.stringify(sources())) throw Error("Files changed during verification");
	indexPdf(pdf, args.slice(3), env);
	const dir = join(data, "zsf-links");
	mkdirSync(dir, {recursive:true, mode:0o700});
	const file = join(dir,key+".json");
	writeFileSync(file+".tmp", JSON.stringify(chapters), {mode:0o600});
	renameSync(file+".tmp",file);
	console.log(basename(pdf), count(info), "pages verified");
} finally { rmSync(temp,{recursive:true,force:true}); }
