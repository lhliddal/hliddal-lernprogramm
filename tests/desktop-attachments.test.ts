import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";

interface PathBridge {
	platform: string;
	getPathForFile(file: unknown): string;
	chooseAttachmentFolder(...args: unknown[]): Promise<string | null>;
	expandWindow(minimumCssWidth?: number): void;
	[key: string]: unknown;
}

/** Execute the actual preload in a VM, without Electron, IPC or app startup. */
function fixture(resolve: (file: unknown) => string) {
	let bridge!: PathBridge;
	const supplied: unknown[] = [];
	const sent: unknown[][] = [];
	const invoked: unknown[][] = [];
	const imports: string[] = [];
	const exposed: string[] = [];
	const electron = {
		contextBridge: { exposeInMainWorld(name: string, surface: PathBridge) { exposed.push(name); bridge = surface; } },
		webUtils: { getPathForFile(file: unknown) { supplied.push(file); return resolve(file); } },
		ipcRenderer: {
			on() {}, removeListener() {},
			send: (...args: unknown[]) => { sent.push(args); },
			invoke: (...args: unknown[]) => { invoked.push(args); return Promise.resolve(); },
		},
	};
	runInNewContext(readFileSync(new URL("../electron/preload.cjs", import.meta.url), "utf8"), {
		process: { platform: "darwin", argv: [] },
		require: (name: string) => { imports.push(name); assert.equal(name, "electron"); return electron; },
	});
	return { bridge, supplied, sent, invoked, imports, exposed, electron };
}

describe("path-only preload bridge", () => {
	it("forwards the exact supplied File identity to webUtils, returning only the backing path without IPC", () => {
		const file = new File(["synthetic fixture"], "display-name.pdf", { type: "application/pdf" });
		let reads = 0;
		for (const method of ["text", "arrayBuffer", "stream"] as const) {
			Object.defineProperty(file, method, { value: () => { reads++; throw new Error("Must not read file content"); } });
		}
		const fullPath = "/actual/course/notes with `backticks`.pdf";
		const f = fixture((supplied) => { assert.equal(supplied, file); return fullPath; });
		assert.deepEqual(f.exposed, ["lh"]);
		assert.deepEqual(f.imports, ["electron"]);
		assert.equal(f.bridge.getPathForFile(file), fullPath);
		assert.equal(f.supplied.length, 1);
		assert.equal(f.supplied[0], file);
		assert.notEqual(fullPath, file.name);
		assert.equal(reads, 0);
		assert.deepEqual(f.sent, []);
		assert.deepEqual(f.invoked, []);
	});

	it("keeps Electron's empty result for a File without an OS backing path, never substituting its name", () => {
		const virtual = new File(["virtual"], "/misleading/full/path.pdf");
		const f = fixture(() => "");
		assert.equal(f.bridge.getPathForFile(virtual), "");
		assert.equal(f.supplied[0], virtual);
		assert.deepEqual(f.sent, []);
		assert.deepEqual(f.invoked, []);
	});

	it("preserves webUtils errors for invalid File arguments instead of inventing a path", () => {
		const invalid = { name: "/misleading/filename.pdf", path: "/not/a/capability.pdf" };
		const error = new TypeError("Expected a File");
		const f = fixture((supplied) => { assert.equal(supplied, invalid); throw error; });
		assert.throws(() => f.bridge.getPathForFile(invalid), (caught) => caught === error);
		assert.equal(f.supplied[0], invalid);
		assert.deepEqual(f.sent, []);
		assert.deepEqual(f.invoked, []);
	});

	it("keeps the explicit preload surface free of general Electron and filesystem APIs", () => {
		const f = fixture(() => "");
		assert.deepEqual(Object.keys(f.bridge).sort(), [
			"chatgpt", "checkForUpdates", "chooseAttachmentFolder", "dismissStartupMessage", "expandWindow", "getPathForFile", "getUpdateState", "getZoom",
			"installUpdate", "onOpenSettings", "onUpdateStatus", "onZoom", "openPluginsFolder", "platform", "setAppearance", "snoozeUpdate", "subscriptions", "takeStartupMessage", "uiPreferences",
		]);
		assert.deepEqual(Object.keys(f.bridge.uiPreferences as object).sort(), ["read", "write"]);
		assert.equal(f.bridge.platform, "darwin");
		for (const name of ["webUtils", "ipcRenderer", "electron", "fs", "require", "readFile", "writeFile", "uploadFile", "openPath"]) {
			assert.equal(Object.hasOwn(f.bridge, name), false, name);
		}
		assert.notEqual(f.bridge.getPathForFile, f.electron.webUtils.getPathForFile, "webUtils itself is not exposed");
	});

	it("forwards only the optional CSS width on the existing desktop expansion channel", () => {
		const f = fixture(() => "");
		f.bridge.expandWindow();
		f.bridge.expandWindow(565);
		assert.deepEqual(f.sent, [["lh:expand-window"], ["lh:expand-window", 565]]);
	});

	it("folder picker invokes only its whitelisted mode, never forwarding renderer options", async () => {
		const f = fixture(() => "");
		await f.bridge.chooseAttachmentFolder({ properties: ["openFile", "multiSelections"], defaultPath: "/private" });
		assert.deepEqual(f.invoked, [["lh:attachment:pick", "folder"]]);
		assert.deepEqual(f.supplied, []);
	});

	it("retains context isolation, sandbox and disabled Node integration in the production window", () => {
		const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
		assert.match(main, /webPreferences:\s*\{\s*contextIsolation:\s*true,\s*sandbox:\s*true,\s*nodeIntegration:\s*false,/);
		assert.match(main, /preload:\s*path\.join\(__dirname,\s*"preload\.cjs"\)/);
	});
});

const { pickAttachmentPath } = createRequire(import.meta.url)("../electron/attachment-picker.cjs");

function pickerFixture() {
	const win = {};
	const mainFrame = { url: "http://127.0.0.1:1234/" };
	const event = { sender: { mainFrame }, senderFrame: mainFrame };
	const calls: unknown[][] = [];
	const deps = {
		BrowserWindow: { fromWebContents: (sender: unknown) => sender === event.sender ? win : null },
		trustedAppWindows: new Set([win]), origin: "http://127.0.0.1:1234",
		dialog: { showOpenDialog: async (...args: unknown[]) => { calls.push(args); return { canceled: false, filePaths: ["/course/empty folder"] }; } },
	};
	return { win, mainFrame, event, deps, calls };
}

it("native attachment picker owns the dialog parent/options and returns ONE original directory path without enumeration", async () => {
	const f = pickerFixture();
	assert.equal(await pickAttachmentPath(f.event, "folder", f.deps), "/course/empty folder");
	assert.deepEqual(f.calls, [[f.win, { properties: ["openDirectory"] }]]);
});
for (const [canceled, filePaths] of [[true, ["/ignored"]], [false, []]] as const) it(`native cancellation/empty result returns null (${canceled})`, async () => {
	const f = pickerFixture();
	f.deps.dialog.showOpenDialog = async () => ({ canceled, filePaths: [...filePaths] });
	assert.equal(await pickAttachmentPath(f.event, "folder", f.deps), null);
});
for (const mode of [undefined, null, "files", "openDirectory", { mode: "folder" }, { properties: ["openFile"] }]) it(`rejects unsupported renderer mode ${JSON.stringify(mode)} before opening a dialog`, async () => {
	const f = pickerFixture();
	await assert.rejects(pickAttachmentPath(f.event, mode, f.deps), /Unsupported attachment picker mode/);
	assert.deepEqual(f.calls, []);
});
for (const kind of ["unregistered window", "foreign origin", "subframe", "malformed origin", "unknown sender"] as const) it(`rejects ${kind} before opening a dialog`, async () => {
	const f = pickerFixture();
	if (kind === "unregistered window") f.deps.trustedAppWindows.clear();
	if (kind === "foreign origin") f.mainFrame.url = "http://127.0.0.1:5678/";
	if (kind === "malformed origin") f.mainFrame.url = "not-a-url";
	if (kind === "subframe") f.event.senderFrame = { ...f.mainFrame };
	if (kind === "unknown sender") f.deps.BrowserWindow.fromWebContents = () => null;
	await assert.rejects(pickAttachmentPath(f.event, "folder", f.deps), /Untrusted desktop request/);
	assert.deepEqual(f.calls, []);
});
it("dialog errors propagate without manufacturing a path", async () => {
	const f = pickerFixture();
	f.deps.dialog.showOpenDialog = async () => { throw new Error("fixture failure"); };
	await assert.rejects(pickAttachmentPath(f.event, "folder", f.deps), /fixture failure/);
});
it("production IPC registration supplies the owned windows and exact application origin", () => {
	const main = readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
	assert.match(main, /ipcMain\.handle\("lh:attachment:pick", \(event, mode\) => pickAttachmentPath\(event, mode, \{\s*BrowserWindow, dialog, trustedAppWindows, origin: new URL\(url\)\.origin,/);
});
