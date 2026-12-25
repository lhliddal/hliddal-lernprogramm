import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it, test } from "node:test";
import nextConfig from "../next.config.ts";
import * as fs from "node:fs";
import ts from "typescript";

/** JS matcher + config-policy regressions; native Turbopack needs the real payload gate. */

const require = createRequire(import.meta.url);
// Use Next's actual bundled matcher, not a different glob implementation.
const picomatch = require("next/dist/compiled/picomatch");
const { makeIgnoreFn } = require("next/dist/build/collect-build-traces");
const patterns = nextConfig.outputFileTracingExcludes!["*"];

describe("standalone JavaScript tracing exclusions and native workaround policy", () => {
	for (const windows of [false, true]) {
		const root = windows ? "C:\\build\\learnharness" : "/build/learnharness";
		const file = (relative: string) => root + (windows ? "\\" : "/") + (windows ? relative.replaceAll("/", "\\") : relative);
		const ignored = picomatch(patterns, { contains: true, dot: true, windows });
		it(`excludes genuine data directories and secrets (${windows ? "Windows" : "POSIX"})`, () => {
			for (const relative of ["data/canary.json", "nested/data/private.json", "auth.json", ".env", ".env.local", "chatgpt-credentials.json", "github-copilot-credentials.json", "xai-credentials.json", "chatgpt-credentials.json.fixture.tmp", "github-copilot-credentials.json.fixture.tmp", "xai-credentials.json.fixture.tmp"]) {
				assert.equal(ignored(file(relative)), true, relative);
			}
			// The explicit includes remain necessary: this raw ignore still matches SDK data.
			assert.equal(ignored(file("node_modules/@earendil-works/pi-ai/dist/providers/data/models.json")), true);
			assert.ok(nextConfig.outputFileTracingIncludes!["*"]!.includes("node_modules/@earendil-works/pi-ai/dist/providers/data/**/*"));
		});
		it(`does not confuse dependency suffixes with data directories (${windows ? "Windows" : "POSIX"})`, () => {
			for (const relative of ["node_modules/gcp-metadata/build/src/index.js", "node_modules/form-data/lib/form_data.js", "node_modules/@swc/helpers/_/_ts_metadata.js", "node_modules/@swc/helpers/_/_ts_metadata/index.js", "node_modules/somedata/runtime.js"]) {
				assert.equal(ignored(file(relative)), false, relative);
				assert.equal(picomatch("data/**/*", { contains: true, dot: true, windows })(file("node_modules/gcp-metadata/build/src/index.js")), true, "old pattern must reproduce the bug");
			}
		});
		it(`excludes the bundled Claude CLI while keeping the SDK (${windows ? "Windows" : "POSIX"})`, () => {
			assert.equal(ignored(file("node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude")), true);
			assert.equal(ignored(file("node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs")), false);
		});
	}
	it("uses the installed Next JavaScript early-ignore function on the host platform", () => {
		const root = process.cwd();
		const ignore = makeIgnoreFn(root, patterns);
		assert.equal(ignore(`${root}/data/private.json`), true);
		assert.equal(ignore(`${root}/node_modules/gcp-metadata/build/src/index.js`), false);
	});
	it("limits exclusions to learner data, secrets and the bundled Claude CLI", () => {
		assert.deepEqual(patterns, ["**/data/**/*", "auth.json", "chatgpt-credentials.json*", "github-copilot-credentials.json*", "xai-credentials.json*", ".env*", "node_modules/@anthropic-ai/claude-agent-sdk-*/**/*"]);
	});
	it("retains exactly the narrow native-Turbopack closure workaround and existing runtime includes", () => {
		assert.deepEqual(nextConfig.outputFileTracingIncludes!["*"], [
			"node_modules/@puppeteer/browsers/lib/browser-data/**/*.js",
			"node_modules/pdfjs-dist/legacy/**/*",
			"node_modules/pdfjs-dist/standard_fonts/**/*",
			"node_modules/pdfjs-dist/wasm/**/*",
			"node_modules/@napi-rs/canvas-*/**/*",
			"src/agent/prompts/side-chat/*.md",
			"src/agent/prompts/ilm/*.md",
			"src/agent/image-processing/*.mjs",
			"src/agent/image-processing/LICENSE",
			"node_modules/@silvia-odwyer/photon-node/**/*",
			"node_modules/@resvg/resvg-js-*/**/*",
			"src/server/local-stt/*.cjs",
			"node_modules/sherpa-onnx-*/**/*",
			"src/server/session-query/*.cjs",
			"node_modules/@earendil-works/pi-ai/dist/providers/data/**/*",
			"node_modules/@earendil-works/pi-ai/dist/auth/oauth/{load,github-copilot,xai,device-code,trusted-url}.js",
			"node_modules/@earendil-works/pi-ai/dist/utils/sleep.js",
			"node_modules/@earendil-works/pi-agent-core/dist/**/*.json",
			"node_modules/gcp-metadata/**/*",
			"node_modules/json-bigint/**/*",
			"node_modules/bignumber.js/**/*",
		]);
	});
	it("limits the workaround to its three packages, never learner data or unrelated dependencies", () => {
		const closure = nextConfig.outputFileTracingIncludes!["*"]!.slice(-3);
		const included = picomatch(closure, { dot: true });
		for (const file of ["node_modules/gcp-metadata/build/src/index.js", "node_modules/json-bigint/lib/parse.js", "node_modules/bignumber.js/bignumber.js"]) assert.equal(included(file), true, file);
		for (const file of ["data/private.json", "nested/data/private.json", "auth.json", ".env.local", "node_modules/unrelated/runtime.js", "node_modules/gcp-metadata-lookalike/index.js"]) assert.equal(included(file), false, file);
	});
});

/** Source guard for the experimentally verified Turbopack privacy boundary.
 * Path producers can trace data even without reads, and a later join can
 * reintroduce assets despite an upstream opt-out. Actual deployment behavior
 * is checked by the production payload guard and source-free smoke.
 */

function paths(relative: string) {
	const text = fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");
	const file = ts.createSourceFile(relative, text, ts.ScriptTarget.Latest, true);
	const calls: ts.CallExpression[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
			&& node.expression.expression.getText(file) === "path"
			&& ["join", "resolve"].includes(node.expression.name.text)) calls.push(node);
		ts.forEachChild(node, visit);
	};
	visit(file);
	const ignored = (call: ts.CallExpression) => /\/\*\s*turbopackIgnore:\s*true\s*\*\//.test(
		text.slice(call.expression.end, call.arguments[0]!.getStart(file)),
	);
	return { file, calls, ignored };
}

test("config opts out each mutable path producer, retaining the shipped prompt asset", () => {
	const { file, calls, ignored } = paths("config.ts");
	const prompt = calls.filter(call => ts.isPropertyAssignment(call.parent) && call.parent.name.getText(file) === "teacherPrompt");
	assert.equal(prompt.length, 1);
	assert.equal(ignored(prompt[0]!), false, "the built-in teacher prompt must remain traceable");
	const mutable = calls.filter(call => !prompt.includes(call));
	assert.ok(mutable.length > 0);
	for (const call of mutable) assert.ok(ignored(call), `Runtime path must not ship: ${call.getText(file)}`);
});

test("selected/imported custom theme filenames never become deployment assets", () => {
	const { file, calls, ignored } = paths("src/store/themes.ts");
	assert.equal(calls.length, 1);
	assert.ok(ignored(calls[0]!), `Runtime theme path must not ship: ${calls[0]!.getText(file)}`);
});

test("plugin runtime and background capture paths never become deployment assets", () => {
	for (const relative of ["src/server/plugins.ts", "src/agent/background-capture.ts"]) {
		const { file, calls, ignored } = paths(relative);
		const runtime = calls;
		assert.equal(runtime.length, relative === "src/server/plugins.ts" ? 5 : 2);
		for (const call of runtime) assert.ok(ignored(call), `Runtime path must not ship: ${call.getText(file)}`);
	}
});

test("independent plugin-data and provider-debug filename producers retain their opt-outs", () => {
	for (const [relative, matches, count] of [
		["src/store/plugin-data-paths.ts", (_call: ts.CallExpression) => true, 3],
		["src/store/plugin-task-records.ts", (call: ts.CallExpression) => call.arguments.length === 2 && ts.isStringLiteral(call.arguments[1]!) && call.arguments[1]!.text === "tasks", 2],
		["src/server/plugin-inference.ts", (call: ts.CallExpression) => call.arguments.length === 2 && ts.isStringLiteral(call.arguments[1]!) && call.arguments[1]!.text === "usage.jsonl", 1],
		["src/agent/provider-events.ts", (call: ts.CallExpression, file: ts.SourceFile) => call.arguments[0]?.getText(file) === "providerEventsDir.current", 1],
		["src/agent/tools/pdf-read.ts", (call: ts.CallExpression, file: ts.SourceFile) => call.arguments[0]?.getText(file) === "dir", 3],
	] as const) {
		const { file, calls, ignored } = paths(relative);
		const matched = calls.filter(call => matches(call, file));
		assert.equal(matched.length, count, `${relative}: expected independently traced runtime producers`);
		for (const call of matched) assert.ok(ignored(call), `${relative}: runtime data must not be traced`);
	}
});

test("headless browser-service spawn keeps its turbopackIgnore opt-out", () => {
	const text = fs.readFileSync(new URL("../src/agent/subagents/headless.ts", import.meta.url), "utf8");
	const file = ts.createSourceFile("src/agent/subagents/headless.ts", text, ts.ScriptTarget.Latest, true);
	const spawns: ts.CallExpression[] = [];
	const visit = (node: ts.Node) => {
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "spawn") spawns.push(node);
		ts.forEachChild(node, visit);
	};
	visit(file);
	assert.equal(spawns.length, 1);
	assert.match(text.slice(spawns[0]!.expression.end, spawns[0]!.arguments[0]!.getStart(file)), /\/\*\s*turbopackIgnore:\s*true\s*\*\//);
});
