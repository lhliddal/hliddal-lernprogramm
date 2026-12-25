import assert from "node:assert/strict";
import * as fs from "node:fs";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { setupPlugins } from "../scripts/setup-plugins.mjs";
import { buildCorePlugins, readCoreCatalog, validateCorePackages } from "../scripts/build-core-plugins.mjs";

function fixture(run: (root: string, plugin: (id: string, sdk?: boolean, lock?: boolean) => void) => void) {
	const root = mkdtempSync(path.join(tmpdir(), "lh-plugin-setup-"));
	mkdirSync(path.join(root, "plugins"));
	try {
		run(root, (id, sdk = false, lock = true) => {
			const directory = path.join(root, "plugins", id);
			mkdirSync(directory, { recursive: true });
			writeFileSync(path.join(directory, "package.json"), JSON.stringify({ scripts: sdk ? { sdk: "generate-types" } : {} }));
			if (lock) writeFileSync(path.join(directory, "package-lock.json"), "{}");
		});
	} finally { rmSync(root, { recursive: true, force: true }); }
}

test("plugin setup generates SDKs before locked installs in deterministic source-package order", () => {
	fixture((root, plugin) => {
		plugin("z-types", true); plugin("a-javascript");
		mkdirSync(path.join(root, "plugins", "not-a-package"));
		mkdirSync(path.join(root, "data", "plugins", "learner-installation"), { recursive: true });
		const calls: { args: string[]; cwd: string }[] = [];
		setupPlugins(root, { run: (args: string[], cwd: string) => { calls.push({ args, cwd }); } });
		assert.deepEqual(calls, [
			{ args: ["ci"], cwd: path.join(root, "plugins", "a-javascript") },
			{ args: ["run", "sdk"], cwd: path.join(root, "plugins", "z-types") },
			{ args: ["ci"], cwd: path.join(root, "plugins", "z-types") },
		]);
		assert.ok(calls.every(call => !call.args.some(arg => ["build", "install", "test"].includes(arg))), "Setup never builds, copies, enables or runs plugins");
	});
});

test("plugin setup refuses missing lockfiles before starting any installs", () => {
	fixture((root, plugin) => {
		plugin("a-valid", true); plugin("z-unlocked", false, false);
		const calls: unknown[] = [];
		assert.throws(() => setupPlugins(root, { run: (...args: unknown[]) => { calls.push(args); } }), /z-unlocked.*package-lock\.json/);
		assert.deepEqual(calls, []);
	});
});

test("plugin setup stops at a failed SDK generation rather than installing that or later packages", () => {
	fixture((root, plugin) => {
		plugin("a-types", true); plugin("z-later");
		const calls: string[][] = [];
		assert.throws(() => setupPlugins(root, { run: (args: string[]) => { calls.push(args); throw new Error("SDK failed"); } }), /SDK failed/);
		assert.deepEqual(calls, [["run", "sdk"]]);
	});
});

test("plugin setup stops at a failed locked install", () => {
	fixture((root, plugin) => {
		plugin("a-first"); plugin("z-later");
		const calls: string[][] = [];
		assert.throws(() => setupPlugins(root, { run: (args: string[]) => { calls.push(args); throw new Error("Locked install failed"); } }), /Locked install failed/);
		assert.deepEqual(calls, [["ci"]]);
	});
});

test("contributor and CI entry points prepare plugins before typechecking or building", () => {
	const root = path.resolve(import.meta.dirname, "..");
	const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
	assert.equal(pkg.scripts["plugins:setup"], "node scripts/setup-plugins.mjs");
	for (const workflow of ["ci.yml", "release.yml"]) {
		const source = readFileSync(path.join(root, ".github", "workflows", workflow), "utf8");
		for (const section of source.split("- run: npm ci").slice(1)) {
			const gate = /- run: npm run (typecheck|build)/.exec(section);
			if (!gate) continue;
			const setup = section.indexOf("- run: npm run plugins:setup");
			assert.ok(setup >= 0 && setup < gate.index, `${workflow}: clean-checkout gates require plugin setup first`);
		}
	}
	assert.match(readFileSync(path.join(root, "docs", "development.md"), "utf8"), /npm run plugins:setup/);
});

function buildFixture(run: (root: string, calls: string[]) => void) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-core-build-"));
	try {
		fs.writeFileSync(path.join(root, "core-plugins.json"), JSON.stringify(["one", "two"]));
		fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.4.1" }));
		for (const id of ["one", "two", "ui-showcase"]) {
			const code = path.join(root, "plugins", id, "dist"); fs.mkdirSync(path.join(code, "assets"), { recursive: true });
			fs.writeFileSync(path.join(code, "manifest.json"), JSON.stringify({ apiVersion: 1, id, name: id, version: "1.0.0", minAppVersion: "0.4.1", main: "main.js" }));
			fs.writeFileSync(path.join(code, "main.js"), "export const bundled = true;");
			fs.writeFileSync(path.join(code, "assets", "font.woff"), "font"); fs.writeFileSync(path.join(code, "LICENSE"), "license");
		}
		run(root, []);
	} finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test("builds only catalog packages deterministically; stages complete distributions, replacing stale extras", () => buildFixture((root, calls) => {
	fs.mkdirSync(path.join(root, "core-plugins", "stale"), { recursive: true });
	fs.chmodSync(path.join(root, "plugins", "one", "dist"), 0o700);
	fs.chmodSync(path.join(root, "plugins", "one", "dist", "main.js"), 0o600);
	buildCorePlugins(root, { run: (_args: string[], cwd: string) => { calls.push(path.basename(cwd)); } });
	assert.deepEqual(calls, ["one", "two"]);
	const out = path.join(root, "core-plugins"); assert.deepEqual(fs.readdirSync(out), ["one", "two"]);
	assert.equal(fs.readFileSync(path.join(out, "one", "LICENSE"), "utf8"), "license");
	assert.equal(fs.readFileSync(path.join(out, "two", "assets", "font.woff"), "utf8"), "font");
	validateCorePackages(root, out);
	if (process.platform !== "win32") {
		assert.equal(fs.statSync(out).mode & 0o777, 0o755, "mkdtemp's private mode must not ship as app code");
		assert.equal(fs.statSync(path.join(out, "one")).mode & 0o777, 0o755);
		assert.equal(fs.statSync(path.join(out, "one", "main.js")).mode & 0o777, 0o644);
	}
	assert.equal(fs.existsSync(path.join(root, "data")), false);
}));

test("failed builds/validation leave the previous staged tree intact", () => buildFixture((root) => {
	const out = path.join(root, "core-plugins"); fs.mkdirSync(out); fs.writeFileSync(path.join(out, "previous"), "keep");
	assert.throws(() => buildCorePlugins(root, { run: () => { throw Error("build failed"); } }), /build failed/);
	assert.equal(fs.readFileSync(path.join(out, "previous"), "utf8"), "keep");
	fs.rmSync(path.join(root, "plugins", "two", "dist", "main.js"));
	assert.throws(() => buildCorePlugins(root, { run() {} }), /main\.js/);
	assert.equal(fs.readFileSync(path.join(out, "previous"), "utf8"), "keep");
}));

test("staging rejects data, credentials, source/tooling and symlinks instead of copying them", () => {
	for (const entry of ["data/private.json", "auth.json", ".env", "tests/test.js", "node_modules/x/index.js", "src/main.ts", "linked"]) buildFixture(root => {
		const code = path.join(root, "plugins", "one", "dist"); const file = path.join(code, entry);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		if (entry === "linked") fs.symlinkSync(path.join(code, "main.js"), file); else fs.writeFileSync(file, "private");
		assert.throws(() => buildCorePlugins(root, { run() {} }), /Unsafe|Refusing/);
		assert.equal(fs.existsSync(path.join(root, "core-plugins")), false);
	});
});

test("payload validation requires the exact catalog and compatible manifests", () => buildFixture(root => {
	buildCorePlugins(root, { run() {} }); const out = path.join(root, "core-plugins");
	fs.mkdirSync(path.join(out, "ui-showcase")); assert.throws(() => validateCorePackages(root, out), /catalog/);
	fs.rmSync(path.join(out, "ui-showcase"), { recursive: true });
	fs.rmSync(path.join(out, "one", "manifest.json")); assert.throws(() => validateCorePackages(root, out), /manifest/);
}));

test("Core Session Notes is staged at 0.9.0, not before the app version bump", () => buildFixture(root => {
	const id = "session-notes";
	assert.ok(readCoreCatalog(path.resolve(import.meta.dirname, "..")).includes(id));
	const manifest = fs.readFileSync(new URL("../plugins/session-notes/manifest.json", import.meta.url), "utf8");
	const { main, backend, styles } = JSON.parse(manifest);
	const code = path.join(root, "plugins", id, "dist");
	fs.mkdirSync(code, { recursive: true });
	fs.writeFileSync(path.join(code, "manifest.json"), manifest);
	for (const entry of [main, backend, styles]) fs.writeFileSync(path.join(code, entry), "fixture asset");
	fs.writeFileSync(path.join(root, "core-plugins.json"), JSON.stringify([id]));
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.8.0" }));
	assert.throws(() => buildCorePlugins(root, { run() {} }), /Requires LearnHarness 0\.9\.0/);
	assert.equal(fs.existsSync(path.join(root, "core-plugins")), false);
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.9.0" }));
	buildCorePlugins(root, { run() {} });
	assert.equal(fs.readFileSync(path.join(root, "core-plugins", id, "manifest.json"), "utf8"), manifest);
}));

test("all supported development/build entry points stage core packages", () => {
	const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
	assert.equal(pkg.scripts["plugins:build-core"], "node scripts/build-core-plugins.mjs");
	assert.equal(pkg.scripts["plugins:build-authoring"], "node scripts/build-plugin-authoring.mjs");
	for (const command of ["dev", "build"]) assert.match(pkg.scripts[command], /npm run plugins:build-core && npm run plugins:build-authoring && next /);
	assert.match(pkg.scripts["desktop:dev"], /npm run dev/); assert.match(pkg.scripts["desktop:dist"], /npm run build/);
});
