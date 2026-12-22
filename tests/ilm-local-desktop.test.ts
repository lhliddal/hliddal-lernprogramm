import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const source = fs.readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);

test("local app reopens its own profile without touching original or dev data", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ilm-local-profile-"));
  const appData = path.join(root, "Application Support");
  const original = path.join(appData, "LearnHarness");
  const dev = path.join(appData, "Hliddal Lernprogramm-dev");
  const local = path.join(appData, "Hliddal Lernprogramm");
  try {
    for (const [dir, marker] of [[original, "original"], [dev, "dev"]] as const) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "marker"), marker);
    }
    async function boot() {
      const paths = new Map<string, string>([["appData", appData]]);
      let lockProfile: string | undefined;
      let serverEnv: Record<string, string> | undefined;
      const app = {
        setName(name: string) { assert.equal(name, "Hliddal Lernprogramm"); },
        getPath: (key: string) => paths.get(key)!,
        setPath: (key: string, value: string) => paths.set(key, value),
        requestSingleInstanceLock: () => { lockProfile = paths.get("userData"); return false; },
        quit() {},
      };
      const context = {
        require(id: string) {
          if (id === "electron") return { app };
          if (id === "node:child_process") return {
            spawn: (_command: string, _args: string[], options: { env: Record<string, string> }) => {
              serverEnv = options.env;
              return Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
            },
          };
          return mainRequire(id);
        },
        process: { argv: [], env: { LH_DATA_DIR: original, LH_AUTH_FILE: path.join(original, "auth.json") },
          platform: "darwin", execPath: "/synthetic/electron", resourcesPath: root, on() {} },
        __dirname: path.dirname(mainFile), URL, AbortController,
      };
      runInNewContext(source, context, { filename: mainFile });
      await runInNewContext("startServer(12345)", context);
      assert.equal(lockProfile, local);
      assert.equal(paths.get("sessionData"), local);
      assert.equal(serverEnv?.LH_DATA_DIR, path.join(local, "data"));
      assert.equal(serverEnv?.LH_AUTH_FILE, path.join(local, "auth.json"));
      return serverEnv!.LH_DATA_DIR!;
    }
    const data = await boot();
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, "chat-marker"), "synthetic chat");
    const reopened = await boot();
    assert.equal(fs.readFileSync(path.join(reopened, "chat-marker"), "utf8"), "synthetic chat");
    assert.equal(fs.readFileSync(path.join(original, "marker"), "utf8"), "original");
    assert.equal(fs.readFileSync(path.join(dev, "marker"), "utf8"), "dev");
    assert.deepEqual(fs.readdirSync(original), ["marker"]);
    assert.deepEqual(fs.readdirSync(dev), ["marker"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
