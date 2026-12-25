/** Which tests the pre-push check runs for a change (scripts/check-changed.mjs). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { selectTests } from "../scripts/check-changed.mjs";

const repository: Record<string, string> = {
	"src/leaf.ts": "export const leaf = 1;",
	"src/middle.ts": `import { leaf } from "./leaf"; import "./removed.ts";`,
	"src/loader.ts": `read(path.join(root, "src", "texts", name));`,
	"src/texts/one.md": "",
	"tool/build.mjs": `compile(path.join(ROOT, "src", "leaf.ts"));`,
	"plugins/sample/main.ts": "",
	"tests/middle.test.ts": `await import("../src/middle.ts");`,
	"tests/loader.test.ts": `import "@/src/loader";`,
	"tests/tool.test.ts": `spawnSync(node, ["tool/build.mjs"]);`,
	"tests/other.test.ts": `fetch("/plugins/"); join(temporary, "plugins");`,
};
const select = (...changed: string[]) => selectTests(Object.keys(repository), changed, file => repository[file]!);

test("a change selects the tests that import or name it, through other files", () => {
	assert.deepEqual(select("src/leaf.ts"), ["tests/middle.test.ts", "tests/tool.test.ts"]);
	assert.deepEqual(select("src/texts/one.md"), ["tests/loader.test.ts"]);
	assert.deepEqual(select("src/texts/added.md"), ["tests/loader.test.ts"]);
	assert.deepEqual(select("src/removed.ts"), ["tests/middle.test.ts"]);
	assert.deepEqual(select("tests/other.test.ts"), ["tests/other.test.ts"]);
});

test("nearest first: changed tests, then direct users", () => {
	assert.deepEqual(select("src/middle.ts", "tests/other.test.ts"), ["tests/other.test.ts", "tests/middle.test.ts"]);
	assert.deepEqual(select("tool/build.mjs", "src/leaf.ts"), ["tests/tool.test.ts", "tests/middle.test.ts"]);
});

test("URLs and single words are not directories", () => {
	assert.deepEqual(select("plugins/sample/main.ts"), []);
});

test("global configuration selects every test, those near other changes first", () => {
	for (const file of ["package.json", "package-lock.json", "tsconfig.json"]) assert.equal(select(file).length, 4);
	assert.equal(select("package.json", "src/texts/one.md")[0], "tests/loader.test.ts");
});

test("focus finds the nearest tests for each change independently and only once", () => {
	const files: Record<string, string> = {
		...repository,
		"tests/leaf.test.ts": 'import "../src/leaf";',
		"tests/also-leaf.test.ts": 'import "../src/leaf";',
	};
	const changed = ["src/leaf.ts", "src/texts/one.md", "tests/leaf.test.ts"];
	const read = (file: string) => files[file]!;
	assert.deepEqual(selectTests(Object.keys(files), changed, read, { nearest: true }),
		["tests/leaf.test.ts", "tests/also-leaf.test.ts", "tests/loader.test.ts"]);
	assert.ok(selectTests(Object.keys(files), changed, read).includes("tests/middle.test.ts"));
	assert.throws(() => selectTests(Object.keys(files), [...changed, "plugins/sample/main.ts"], read, { nearest: true }), /plugins\/sample/);
});
