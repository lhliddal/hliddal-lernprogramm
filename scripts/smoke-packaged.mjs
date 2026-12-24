// Exercise the packaged server in Electron's Node mode without opening a window.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const app = path.resolve(process.argv[2] ?? "dist-local/mac-arm64/Hliddal Lernprogramm.app");
const capability = "a".repeat(64);
const mac = process.platform === "darwin";
const resources = path.join(app, mac ? "Contents/Resources" : "resources");
const executable = path.join(app, mac ? "Contents/MacOS/Hliddal Lernprogramm" : "Hliddal Lernprogramm.exe");
for (const file of ["AGPL-3.0.txt", "NOTICE.md", "npm-NOTICES.txt", "LICENSES.chromium.html", "onnxruntime-third-party.txt"]) {
  await fs.access(path.join(resources, "licenses", file));
}
const server = path.join(resources, "server/standalone");
const root = await fs.mkdtemp(path.join(os.tmpdir(), "hliddal-smoke-"));
let child;
let output = "";
try {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const auth = path.join(root, "auth.json");
  await fs.writeFile(auth, "{}\n", { mode: 0o600 });
  child = spawn(executable, [
    ...(mac ? ["--require", path.join(resources, "server-title-guard.cjs")] : []), path.join(server, "server.js"),
  ], {
    cwd: server,
    env: {
      PATH: mac ? "/usr/bin:/bin" : process.env.PATH,
      ...(mac ? {} : { SystemRoot: process.env.SystemRoot, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root }),
      HOME: root, TMPDIR: root, TEMP: root, TMP: root, ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
      LH_DATA_DIR: path.join(root, "data"), LH_AUTH_FILE: auth,
      LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: capability,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let spawnError;
  child.on("error", error => { spawnError = error; });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", data => { output = (output + data).slice(-8000); });
  const base = `http://127.0.0.1:${port}`;
  const headers = { "content-type": "application/json", "x-learnharness-desktop": capability };
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (spawnError || child.exitCode !== null) throw spawnError ?? new Error("Server exited");
    try { if ((await fetch(base, { headers })).ok) { ready = true; break; } } catch { /* starting */ }
    await delay(250);
  }
  assert.ok(ready, "packaged server did not start");
  const subject = "local-test";
  const sources = [
    { label: "Zusammenfassung", kind: "pdf", path: path.join(root, "summary.pdf"), exam: "forbidden", editable: false },
    { label: "Tabellenwerk", kind: "tables", path: path.join(root, "tables.pdf"), exam: "provided", editable: false },
  ];
  for (const source of sources) await fs.copyFile("tests/fixtures/sample-3page.pdf", source.path);
  const catalog = base + "/api/subjects/catalog";
  const initial = await (await fetch(catalog, { headers })).json();
  assert.deepEqual(initial.subjects, []);
  const put = (url, body) => fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });
  const result = await put(catalog, { revision: initial.revision, subjects: [
    { id: subject, semester: "Test", title: "Test", sources },
  ] });
  assert.equal(result.status, 200);
  const saved = await result.json();
  for (const source of sources) assert.equal(saved.availability[source.path], true);
  const options = await fetch(base + "/api/subjects", { headers });
  assert.equal(options.status, 200);
  assert.deepEqual((await options.json())[0].sources,
    sources.map(({ label, exam, editable }) => ({ label, available: true, exam, editable })));
  assert.equal((await put(base + "/api/settings/agent", { referenceMode: "compact" })).status, 200);
  assert.equal((await put(base + "/api/settings/appearance", { collapseReferences: false })).status, 200);
  const { settings } = await (await fetch(base + "/api/settings", { headers })).json();
  assert.equal(settings.agent.referenceMode, "compact");
  assert.equal(settings.appearance.collapseReferences, false);
  const start = async body => fetch(base + "/api/chats", { method: "POST", headers, body: JSON.stringify(body) });
  assert.equal((await start({ learningIsolated: true, hybrid: { subject } })).status, 400);
  const selected = await start({ title: "", prepare: true, hybrid: { subject } });
  assert.equal(selected.status, 200);
  const prepared = await selected.json();
  assert.match(prepared.preparation, /Kein Modell.*Zusammenfassung \(PDF\).*Tabellenwerk \(PDF\)/);
  const session = base + "/api/chats/" + prepared.id;
  const empty = await (await fetch(session, { headers })).json();
  assert.equal(empty.hybrid.subject, subject);
  assert.deepEqual(empty.messages, []);
  const drafts = base + "/api/drafts/" + prepared.id;
  const next = { revision: "a".repeat(32), payload: JSON.stringify({ text: "Test", images: [] }), media: [] };
  assert.equal((await put(drafts, { changes: [{ key: "composer", next }], media: {} })).status, 204);
  assert.deepEqual((await (await fetch(drafts, { headers })).json()).fields, [["composer", next]]);
  const clear = await fetch(session + "/hybrid", { method: "PATCH", headers, body: JSON.stringify({ subject: "" }) });
  assert.equal(clear.status, 200);
  assert.equal((await (await fetch(session, { headers })).json()).hybrid.subject, undefined);
  const created = await fetch(base + "/api/chats", {
    method: "POST", headers, body: JSON.stringify({ title: "Synthetic hybrid smoke", learningIsolated: true }),
  });
  assert.equal(created.status, 200);
  const { id } = await created.json();
  assert.equal(typeof id, "string");
  const loaded = await fetch(base + "/api/chats/" + encodeURIComponent(id), { headers });
  assert.equal(loaded.status, 200);
  const chat = await loaded.json();
  assert.equal(chat.id, id);
  assert.ok(chat.hybrid);
  for (const name of await fs.readdir("src/agent/prompts/ilm")) {
    const relative = path.join("src/agent/prompts/ilm", name);
    assert.deepEqual(await fs.readFile(path.join(server, relative)), await fs.readFile(path.resolve(relative)));
  }
  console.log("Packaged server, explicit start, draft storage, subject selection, isolation and ILM prompts passed.");
} catch (error) {
  console.error(output);
  throw error;
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await new Promise(resolve => child.once("close", resolve));
  }
  await fs.rm(root, { recursive: true, force: true });
}
