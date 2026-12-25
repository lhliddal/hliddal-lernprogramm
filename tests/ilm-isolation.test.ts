import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canShareLearning, isLearningIsolated } from "../src/server/learning-isolation.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ilm-round2-context-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth", "auth.json");
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("T21 native isolated source tools read the attached PDF and refuse other files", async () => {
  const { isolatedSourceTools } = await import("../src/agent/tools/isolated-sources.ts");
  const { readTool } = await import("../src/agent/tools/read.ts");
  const { jobTools } = await import("../src/agent/tools/jobs.ts");
  const { pdfExtract } = await import("../src/agent/subagents/pdf-ops.ts");
  const { chatStore } = await import("../src/store/chats.ts");
  const { jobStore } = await import("../src/store/jobs.ts");
  const { newUserMessage } = await import("../src/core/native-messages.ts");
  const { quoteFilePath } = await import("../src/core/file-paths.ts");
  const attached = path.join(root, "attached.pdf");
  const other = path.join(root, "other.pdf");
  fs.copyFileSync(path.resolve("tests/fixtures/F1.pdf"), attached);
  fs.copyFileSync(path.resolve("tests/fixtures/F2.pdf"), other);
  const link = path.join(root, "other-link.pdf");
  fs.symlinkSync(other, link);
  const chat = chatStore.createChat("isolated", undefined, undefined, true);
  chatStore.saveMessages(chat.id, [newUserMessage("Read " + quoteFilePath(attached))]);
  let dispatched: unknown;
  const native = jobTools({chatId: chat.id, jobStore, spawn: (_job, input) => { dispatched = input; }});
  const tools = isolatedSourceTools({read: readTool, ...native}, chat.id, chatStore);
  assert.deepEqual(Object.keys(tools).sort(), ["pdf", "read"]);
  const result = await tools.pdf!.execute("pdf-1", {path: attached, question: "Read the source"});
  assert.match(JSON.stringify(result), /Dispatched/);
  assert.equal((dispatched as {path: string}).path, fs.realpathSync(attached));
  assert.match(await pdfExtract((dispatched as {path: string}).path, "1"), /Kräfte|Kraft|Force|force|F =/);
  await assert.rejects(tools.pdf!.execute("pdf-2", {path: other, question: "Read"}), /Access denied/);
  await assert.rejects(tools.read!.execute("read-1", {path: link}), /Access denied/);
  const text = path.join(root, "notes.txt");
  fs.writeFileSync(text, "not attached");
  await assert.rejects(tools.read!.execute("read-2", {path: text}), /Access denied/);
});

test("T22 isolated sessions never appear in shared SQL or direct grep", async () => {
  const { chatStore } = await import("../src/store/chats.ts");
  const { querySavedSessions, grepSavedSessions } = await import("../src/server/session-query/evidence.ts");
  const normal = chatStore.createChat("NORMAL-ROUND2");
  const isolated = chatStore.createChat("PRIVATE-ROUND2", undefined, undefined, true);
  assert.deepEqual((await querySavedSessions("SELECT session_id FROM sessions")).rows, [[normal.id]]);
  assert.deepEqual((await querySavedSessions(`SELECT session_id FROM sessions WHERE session_id='${isolated.id}'`)).rows, []);
  assert.deepEqual((await grepSavedSessions({ pattern: "PRIVATE-ROUND2", literal: true, session_id: isolated.id })).hits, []);
  assert.equal(chatStore.getChat(isolated.id)?.learningIsolated, true);
  assert.equal(chatStore.getChat(isolated.id)?.title, "PRIVATE-ROUND2");
});

test("T08 an image-only mathematical page is not reported as extracted text", async () => {
  const { pdfInfo, pdfExtract } = await import("../src/agent/subagents/pdf-ops.ts");
  const scan = path.resolve("tests/fixtures/F3-scan.pdf");
  const info = await pdfInfo(scan);
  assert.equal(info.pages[0]?.text_length, 0);
  assert.equal(info.pages[0]?.image_count, 1);
  assert.equal((await pdfExtract(scan, "1")).replace(/--- Page 1 ---/, "").trim(), "");
});

test("isolated and missing sessions cannot be shared", () => {
	assert.equal(isLearningIsolated({ learningIsolated: true }), true);
	assert.equal(canShareLearning({}), true);
	assert.equal(canShareLearning({ learningIsolated: false }), true);
	assert.equal(canShareLearning({ learningIsolated: true }), false);
	assert.equal(canShareLearning(null), false);
});
