/** Update notice of published builds: GitHub answers, versions and the pause
 * are exercised with a fake fetch and a temporary profile. No network. */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, it } from "node:test";

const { INSTALLERS, createReleaseUpdates, isNewer } = createRequire(import.meta.url)("../electron/release-updates.cjs");
const profile = mkdtempSync(path.join(tmpdir(), "lh-release-updates-"));
after(() => rmSync(profile, { recursive: true, force: true }));

const repository = "https://github.com/example/app";
const redirect = (location?: string, status = 302) => async () => new Response(null, { status, headers: location ? { location } : {} });
const updates = (over: object = {}) => createReleaseUpdates({
	repository, version: "0.9.9", platform: "darwin", profile, fetchImpl: redirect(`${repository}/releases/tag/v0.9.20`), ...over,
});

it("compares versions numerically and rejects anything else", () => {
	assert.ok(isNewer("0.9.10", "0.9.9"));
	assert.ok(isNewer("1.0.0", "0.99.99"));
	for (const [candidate, current] of [["0.9.9", "0.9.9"], ["0.9.9", "0.9.10"], ["0.9.99", "0.10.0"], ["0.10.0-beta", "0.9.9"], ["", "0.9.9"]]) {
		assert.equal(isNewer(candidate, current), false, `${candidate} vs ${current}`);
	}
});

it("asks GitHub without following the redirect and links the installer for this system", async () => {
	const calls: [string, RequestInit][] = [];
	const fetchImpl = async (url: string, init: RequestInit) => { calls.push([url, init]); return redirect(`${repository}/releases/tag/v0.9.20`)(); };
	for (const [platform, installer] of Object.entries(INSTALLERS)) {
		assert.deepEqual(await updates({ platform, fetchImpl }).find(), {
			version: "0.9.20", url: `${repository}/releases/download/v0.9.20/${installer}`,
		});
	}
	assert.equal(calls[0]![0], `${repository}/releases/latest`);
	assert.equal(calls[0]![1].method, "HEAD");
	assert.equal(calls[0]![1].redirect, "manual");
	assert.ok(calls[0]![1].signal);
});

it("offers nothing when current, ahead or without an installer for the system", async () => {
	assert.equal(await updates({ version: "0.9.20" }).find(), null);
	assert.equal(await updates({ version: "0.9.21" }).find(), null);
	assert.equal(await updates({ platform: "linux" }).find(), null);
});

it("treats an unreachable or unexpected answer as an error, never as up to date", async () => {
	for (const location of [undefined, `${repository}/releases`, "https://elsewhere.invalid/releases/tag/v9.9.9", `${repository}/releases/tag/v9.9.9/../../x`]) {
		await assert.rejects(updates({ fetchImpl: redirect(location) }).find(), /no release version/);
	}
	await assert.rejects(updates({ fetchImpl: async () => { throw new Error("offline"); } }).find(), /offline/);
});

it("pauses for one week across restarts and survives damaged records", () => {
	const week = 7 * 24 * 60 * 60 * 1000;
	let time = 1_000_000;
	const now = () => time;
	assert.equal(updates({ now }).snoozed(), false);
	updates({ now }).snooze();
	assert.equal(updates({ now }).snoozed(), true, "a new app start reads the saved pause");
	time += week - 1; assert.equal(updates({ now }).snoozed(), true);
	time += 1; assert.equal(updates({ now }).snoozed(), false);
	time = 0; assert.equal(updates({ now }).snoozed(), false, "a pause from a wrong clock is ignored");
	for (const text of ["{nope", "null", '{"until":"x"}']) {
		writeFileSync(path.join(profile, "update-notice.json"), text);
		assert.equal(updates({ now }).snoozed(), false);
	}
});

it("uses the installer names and marker of the release pipeline", () => {
	const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
	for (const name of Object.values(INSTALLERS) as string[]) {
		for (const file of ["scripts/desktop-release.py", "electron-builder.yml", ".github/workflows/release.yml"]) {
			assert.ok(read(file).includes(name), `${file} is missing ${name}`);
		}
	}
	assert.match(read(".github/workflows/release.yml"), /npm pkg set "version=\$version" hliddalRelease=github/);
	assert.equal(JSON.parse(read("package.json")).hliddalRelease, undefined, "local builds must stay silent");
});
