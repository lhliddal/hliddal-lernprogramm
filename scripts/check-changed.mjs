/** Pre-push check: lint, typecheck and the affected tests nearest to the
 * changes. CI still runs everything. Usage and the selection
 * rule: docs/development.md, "Pre-push check".
 */
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const CODE = /\.[cm]?[jt]sx?$/;
const TEST = /^tests\/[^/]+\.test\.tsx?$/;
const GLOBAL = /^(package(-lock)?\.json|tsconfig[^/]*\.json)$/;
// Tests get what is left of this after the start; see docs/development.md.
const BUDGET_MS = 20_000;
const EXTENSIONS = ["", ".ts", ".tsx", ".js", "/index.ts", "/index.tsx"];

/** Every string in a source file: import specifiers and paths alike. The
 * literal parts of join()/resolve() calls are glued back into one path. */
function strings(file, text, ts) {
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false);
	const found = new Set();
	const visit = node => {
		if (ts.isCallExpression(node) && /(^|\.)(join|resolve)$/.test(node.expression.getText(source))) {
			let run = [];
			for (const argument of [...node.arguments, undefined]) {
				if (argument && ts.isStringLiteralLike(argument)) { run.push(argument.text); continue; }
				if (run.length) found.add(run.join("/"));
				run = [];
				if (argument) visit(argument);
			}
			visit(node.expression);
		} else if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) found.add(node.text);
		else ts.forEachChild(node, visit);
	};
	visit(source);
	return found;
}

/**
 * Test files that reach a changed file, nearest first: changed tests, then those
 * using a changed file directly, then through one more file, and so on. A file
 * reaches another by importing it or by naming it in a string: its file name or
 * path tail, or a directory written with a slash. Deliberately generous.
 * @param {string[]} files repository files (posix, relative)
 * @param {string[]} changed changed files, deleted ones included
 * @param {(file: string) => string} read
 */
export function selectTests(files, changed, read, { nearest = false } = {}) {
	const ts = require("typescript");
	const all = new Set([...files, ...changed]);
	const tests = new Set(files.filter(file => TEST.test(file)).sort());

	const tails = new Map(), directories = new Map();
	const add = (map, key, value) => map.get(key)?.push(value) ?? map.set(key, [value]);
	for (const file of all) {
		const parts = file.split("/");
		for (let i = 0; i < parts.length; i++) add(tails, parts.slice(i).join("/"), file);
		// TypeScript sources are reached by import or by name. Counting them per
		// directory would tie the SDK type tests to every change under src/server.
		if (!/\.[cm]?tsx?$/.test(file)) for (let i = 1; i < parts.length; i++) add(directories, parts.slice(0, i).join("/"), file);
	}
	const targets = (from, literal) => {
		if (literal.length > 200 || /[\s:]/.test(literal)) return [];
		const local = literal.startsWith("@/") ? literal.slice(2)
			: /^\.\.?(\/|$)/.test(literal) ? path.posix.join(path.posix.dirname(from), literal) : undefined;
		if (local !== undefined) {
			const hit = EXTENSIONS.map(end => local + end).find(name => all.has(name));
			if (hit) return [hit];
		}
		const name = literal.replace(/[?#].*$/, "").replace(/^(\.{0,2}\/)+/, "").replace(/(\/\*[^/]*)+$/, "/");
		const trimmed = name.replace(/\/$/, "");
		if (!trimmed) return [];
		if (/\.[a-z0-9]{1,5}$/i.test(trimmed)) return tails.get(trimmed) ?? [];
		// Not directories: URLs such as "/plugins/" and single words such as "data".
		if (literal.startsWith("/") || !(trimmed.includes("/") || name.endsWith("/"))) return [];
		return directories.get(trimmed) ?? directories.get(path.posix.join(path.posix.dirname(from), trimmed)) ?? [];
	};

	const users = new Map();
	for (const file of files) {
		if (!CODE.test(file)) continue;
		for (const literal of strings(file, read(file), ts)) for (const target of targets(file, literal)) add(users, target, file);
	}
	// Search by distance. In focus mode each source gets its own nearest
	// layer, so a direct test of one change cannot hide another change.
	function related(start) {
		const seen = new Set(start);
		let layer = [...seen];
		const found = [];
		while (layer.length) {
			found.push(...layer.filter(file => tests.has(file)));
			if (nearest && found.length) break;
			const next = [];
			for (const file of layer) for (const user of users.get(file) ?? []) {
				if (seen.has(user)) continue;
				seen.add(user);
				next.push(user);
			}
			layer = next;
		}
		return found;
	}
	if (nearest) {
		const selected = changed.map(file => related([file]));
		const missing = changed.filter((_, i) => !selected[i].length);
		if (missing.length) throw Error(`Keine Tests für ${missing.join(", ")} gefunden. Testdateien direkt angeben.`);
		return [...new Set(selected.flat())];
	}
	const near = related(changed);
	return changed.some(file => GLOBAL.test(file)) ? [...new Set([...near, ...tests])] : near;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
const gitList = (...args) => git(...args).split("\0").filter(Boolean);
const tryGit = (...args) => { try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return undefined; } };
const repositoryFiles = () => gitList("ls-files", "-z", "--cached", "--others", "--exclude-standard").filter(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
const diff = (...range) => gitList("diff", "--name-only", "--no-renames", "-z", ...range, "--");

/** Changed files of the pushed refs; null when there is nothing to check. */
function pushedChanges(lines) {
	const changed = new Set();
	let pushing = false;
	for (const line of lines) {
		const [ref, sha, , remote] = line.split(" ");
		if (!sha || /^0+$/.test(sha)) continue; // deletion
		pushing = true;
		const base = (!/^0+$/.test(remote) && tryGit("rev-parse", "--verify", "--quiet", `${remote}^{commit}`)) || tryGit("merge-base", sha, "origin/main");
		// Without a common base everything counts as changed.
		for (const file of base ? diff(base, sha) : ["package.json"]) changed.add(file);
		if (sha !== tryGit("rev-parse", "HEAD") && tryGit("rev-parse", `${sha}^{commit}`) !== tryGit("rev-parse", "HEAD")) console.warn(`check: ${ref} ist nicht ausgecheckt. Geprüft wird der Arbeitsstand, nicht dieser Ref.`);
	}
	if (pushing && git("status", "--porcelain").trim()) console.warn("check: Uncommittete Änderungen vorhanden. Geprüft wird der Arbeitsstand, nicht nur der Push.");
	return pushing ? [...changed] : null;
}

function localChanges(base) {
	const from = tryGit("merge-base", "HEAD", base ?? "@{upstream}") ?? (base ? undefined : tryGit("merge-base", "HEAD", "origin/main"));
	if (!from) throw Error(`Keine Vergleichsbasis: ${base ?? "weder Upstream noch origin/main"}`);
	return [...new Set([...diff(from), ...gitList("ls-files", "-z", "--others", "--exclude-standard")])];
}

/** Run one step, keeping its output until we know whether it failed. */
function step(name, command, args) {
	const started = Date.now(), output = [];
	return new Promise(resolve => {
		const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
		child.stdout.on("data", chunk => output.push(chunk));
		child.stderr.on("data", chunk => output.push(chunk));
		child.on("error", error => output.push(Buffer.from(String(error))));
		child.on("close", code => {
			const ok = code === 0;
			console.log(`check: ${ok ? "ok " : "ROT"} ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
			resolve({ name, ok, output: Buffer.concat(output).toString() });
		});
	});
}

/** Run test files nearest first, at most two at once. At the deadline the running
 * ones are stopped; several files mostly wait for real timers. */
async function runTests(tests, deadline, concurrency) {
	const started = Date.now(), waiting = [...tests], failed = [], unfinished = [];
	// Stopped tests cannot clean up: their data and temporary files go with this folder.
	const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-check-"));
	const env = { ...process.env, NODE_ENV: "test", TMPDIR: scratch, LH_DATA_DIR: path.join(scratch, "data") };
	const worker = async () => {
		for (let file; Date.now() < deadline && (file = waiting.shift());) {
			const output = [];
			// Timed runs need a process group to stop nested servers at the deadline.
			const child = spawn(process.execPath, ["--import", "tsx", file], { env, stdio: ["ignore", "pipe", "pipe"], detached: Number.isFinite(deadline) });
			child.stdout.on("data", chunk => output.push(chunk));
			child.stderr.on("data", chunk => output.push(chunk));
			let stopped = false;
			const timer = deadline < Infinity && setTimeout(() => {
				stopped = true;
				try { process.kill(-child.pid, "SIGKILL"); } catch { /* just ended by itself */ }
			}, deadline - Date.now());
			const code = await new Promise(resolve => child.on("close", resolve));
			clearTimeout(timer);
			if (stopped) unfinished.push(file);
			else if (code !== 0) failed.push({ file, output: Buffer.concat(output).toString() });
		}
	};
	await Promise.all(Array.from({ length: Math.min(concurrency, os.availableParallelism(), tests.length) }, worker));
	fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
	const left = [...unfinished, ...waiting];
	console.log(`check: ${failed.length ? "ROT" : left.length ? "Teilprüfung" : "ok "} tests (${((Date.now() - started) / 1000).toFixed(1)} s), ${tests.length - left.length} von ${tests.length} betroffenen Testdateien`);
	if (left.length) console.log(`check: ${left.length} weitere Testdateien offen${unfinished.length ? `. Abgebrochen: ${unfinished.join(", ")}` : ""}`);
	return { name: "tests", complete: !left.length, ok: !failed.length, output: failed.map(({ file, output }) => `${file}\n${output}`).join("\n") };
}

async function main(argv) {
	const focus = argv[0] === "--focus";
	const deadline = !focus && argv.includes("--all") ? Infinity : Date.now() + BUDGET_MS;
	process.chdir(git("rev-parse", "--show-toplevel").trim());
	const value = flag => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined;
	const changed = focus ? argv.slice(1).map(file => path.relative(process.cwd(), file).split(path.sep).join("/"))
		: argv.includes("--files") ? argv.slice(argv.indexOf("--files") + 1).filter(arg => !arg.startsWith("--"))
		: argv.includes("--pre-push") ? pushedChanges(fs.readFileSync(0, "utf8").split("\n"))
			: localChanges(value("--base"));
	if (!changed) return;
	if (focus && (!changed.length || changed.some(file => !fs.statSync(file, { throwIfNoEntry: false })?.isFile()))) {
		throw Error("npm run test:focus -- <Dateien relativ zum Projekt-Root>");
	}
	// Explicit test files need neither a dependency graph nor a time cutoff.
	const direct = focus && changed.every(file => TEST.test(file));
	const files = direct ? [] : repositoryFiles();
	const tests = direct ? [...new Set(changed)] : selectTests(files, changed, file => fs.readFileSync(file, "utf8"), { nearest: focus });
	if (argv.includes("--list")) return console.log(tests.join("\n"));

	if (focus && !direct) console.log("check: Auswahl", tests.join(", "));
	const result = await runTests(tests, direct ? Infinity : deadline, focus ? 1 : 2);
	if (focus) {
		if (!result.ok) console.error(result.output);
		if (!result.ok || !result.complete) process.exitCode = 1;
		return;
	}

	// import/no-restricted-paths depends on which files exist, which ESLint's
	// per-file cache cannot see: a new file list or resolver setup starts afresh.
	const key = createHash("sha256").update([...files].sort().join("\n"));
	for (const file of ["tsconfig.json", "package-lock.json"]) key.update(fs.readFileSync(file));
	const cache = `node_modules/.cache/check/eslint-${key.digest("hex").slice(0, 16)}`;
	if (!fs.existsSync(cache)) fs.rmSync(path.dirname(cache), { recursive: true, force: true });

	const results = [
		result,
		await step("lint", process.execPath, ["node_modules/eslint/bin/eslint.js", ".", "--cache", "--cache-strategy", "content", "--cache-location", cache]),
		await step("typecheck", process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit"]),
		// Seconds together, so they need no selection.
		await step("python: desktop release", "python3", ["-B", "tests/test_desktop_release.py"]),
		await step("python: skills", "python3", ["-B", "-m", "unittest", "discover", "-s", "tests/skills"]),
	];
	const failed = results.filter(result => !result.ok);
	if (!failed.length) return;
	for (const { name, output } of failed) console.error(`\n── ${name} ──\n${output.trimEnd()}`);
	console.error(`\ncheck: ROT: ${failed.map(result => result.name).join(", ")}`);
	process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main(process.argv.slice(2));
