import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const data = fs.mkdtempSync(path.join(os.tmpdir(), "ilm-isolation-memory-"));
process.env.LH_DATA_DIR = data;
const { chatStore } = await import("../src/store/chats.ts");
const { querySavedSessions, grepSavedSessions, createScopedSessionMemory } = await import("../src/server/session-query/evidence.ts");
test.after(() => fs.rmSync(data, { recursive: true, force: true }));

test("isolated sessions stay in local history and out of shared memory", async () => {
	const normal = chatStore.createChat("normal marker");
	const isolated = chatStore.createChat("isolated marker", undefined, undefined, true);
	assert.equal(chatStore.getChat(isolated.id)?.learningIsolated, true);
	const query = await querySavedSessions("SELECT session_id FROM sessions");
	assert.deepEqual(query.rows, [[normal.id]]);
	const direct = await querySavedSessions(`SELECT session_id FROM sessions WHERE session_id='${isolated.id}'`);
	assert.deepEqual(direct.rows, []);
	const grep = await grepSavedSessions({ pattern: "isolated marker", literal: true, session_id: isolated.id });
	assert.deepEqual(grep.hits, []);
	assert.equal(createScopedSessionMemory(true), undefined);
	assert.ok(createScopedSessionMemory(false));
});
