// Optional local Typst driver. Uses only Node + Typst. Never called by the app.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, readFileSync, readdirSync, renameSync, statSync, watchFile, unwatchFile, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const query = 'query(heading).filter(h => h.has("label") and h.numbering != none).map(h => (tag: h.label, pos: h.location().position(), number: counter(heading).at(h.location()).map(str).join(".")))';

function snapshot(root) {
	const paths = ["main.typ", ...readdirSync(join(root, "chapters")).filter(f => /^[\w-]+\.typ$/.test(f)).sort().map(f => "chapters/" + f)];
	return Object.fromEntries(paths.map(f => [f, hash(join(root, f))]));
}

export function indexPdf(file, flags, env = process.env, before = snapshot(dirname(file))) {
	const root = dirname(file);
	const pdf = hash(file);
	const headings = JSON.parse(execFileSync("typst", ["eval", "--in", "main.typ", query, ...flags], { cwd: root, env, encoding: "utf8" }));
	const labels = new Map(headings.map(h => [h.tag, h]));
	const sections = [];
	for (const name of Object.keys(before)) {
		if (!/^chapters\/\d+_[\w-]+\.typ$/.test(name)) continue;
		const text = readFileSync(join(root, name), "utf8");
		for (const block of text.split(/(?=^={1,2} )/m)) {
			const match = /^={1,2} (.+?)\s+(<[^>]+>)[ \t]*$/m.exec(block);
			const heading = match && labels.get(match[2]);
			if (!heading) continue;
			const { tag, number, pos } = heading;
			sections.push({ number, title: match[1], tag, file: name, ...pos,
				keywords: [...block.matchAll(/^#idx\("([^"]+)"/gm)].map(m => m[1]) });
		}
	}
	if (!sections.length) throw Error("No matching labelled headings");
	if (hash(file) !== pdf || JSON.stringify(snapshot(root)) !== JSON.stringify(before)) throw Error("Source changed during build");
	const dir = join(root, "build");
	mkdirSync(dir, { recursive: true });
	const target = join(dir, basename(file) + ".index.json");
	const tmp = target + "." + process.pid;
	writeFileSync(tmp, JSON.stringify({ version: 1, pdf, hashes: before, sections }, null, 2), { mode: 0o600 });
	renameSync(tmp, target);
	console.log(basename(file), sections.length, "indexed headings");
}

function run([command, input, file, ...flags]) {
	if (input !== "main.typ" || !file?.endsWith(".pdf")) throw Error("Expected main.typ and output.pdf");
	const args = [command, input, file, ...flags];
	if (command === "compile") {
		const before = snapshot(".");
		execFileSync("typst", args, { stdio: "inherit" });
		try { indexPdf(file, flags, process.env, before); }
		catch (error) { console.warn("PDF only:", error.message); }
	} else if (command === "watch") {
		// Watch only the finished PDF and only during the native watch process.
		const changed = (current) => {
			if (!current.size) return;
			try {
				const before = snapshot(".");
				if (Object.keys(before).some(name => statSync(name).mtimeMs > current.mtimeMs)) return;
				indexPdf(file, flags, process.env, before);
			} catch (error) { console.warn("PDF only:", error.message); }
		};
		watchFile(file, { interval: 600 }, changed);
		const child = spawn("typst", args, { stdio: "inherit" });
		for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
		child.on("exit", code => { unwatchFile(file); process.exitCode = code ?? 0; });
	} else throw Error("Expected compile or watch");
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) run(process.argv.slice(2));
