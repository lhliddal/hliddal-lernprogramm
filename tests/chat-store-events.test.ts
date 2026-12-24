/**
 * CHAT STORE EVENT PINS (push-architecture S6, 2026-10-02): the sidebar's
 * 2.5s poll died — list truth now rides chats-changed. The store's law:
 * list-SHAPE writes (create/rename/delete) announce post-write; content
 * writes (messages/usage/settings/tree) are DELIBERATELY silent — the
 * silence law is pinned here so it reads as law, not oversight. Runs
 * under an isolated LH_DATA_DIR (the chat-birth-stamp discipline: the
 * seam is set before any config-loading import, so every app-module
 * import is dynamic).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { assistedPractice, legacyRecall } from "./helpers/session-query-fixtures.ts";
import type { ChatListItem } from "../src/core/contracts/chat.ts";

// ── the seam, BEFORE any config-loading import ──────────────────────────────
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-chat-store-events-"));
process.env.LH_DATA_DIR = TMP_DATA;

const { chatStore } = await import("../src/store/chats.ts");
const { subscribe } = await import("../src/core/events.ts");
const { GET: listChatsRoute, POST: startChat } = await import("../app/api/chats/route.ts");
const { PATCH: patchHybrid } = await import("../app/api/chats/[id]/hybrid/route.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("chat store events (S6: the silence law)", () => {
	it("createChat, renameChat, deleteChat each announce chats-changed", () => {
		let announces = 0;
		const off = subscribe((e) => {
			if (e.type === "chats-changed") announces++;
		});

		const chat = chatStore.createChat("Store events fixture");
		assert.equal(announces, 1, "create announces post-write");

		chatStore.renameChat(chat.id, "Renamed");
		assert.equal(announces, 2, "rename announces (a list-shape write)");

		assert.equal(chatStore.deleteChat(chat.id), true);
		assert.equal(announces, 3, "a real delete announces");
		off();
	});

	it("deleteChat on a missing id stays silent", () => {
		let announces = 0;
		const off = subscribe((e) => {
			if (e.type === "chats-changed") announces++;
		});
		assert.equal(chatStore.deleteChat("chat_never_existed"), false);
		assert.equal(announces, 0, "nothing was written — nothing announced");
		off();
	});

	it("content writes are DELIBERATELY silent (the law)", () => {
		const chat = chatStore.createChat("Silent content fixture");
		let announces = 0;
		const off = subscribe((e) => {
			if (e.type === "chats-changed") announces++;
		});

		// saveMessages: fires per turn-persist — would spam the bus during
		// turns; its list-visible effects arrive via turn-started/settled.
		chatStore.saveMessages(chat.id, [{ id: "m1", role: "user", content: "hello", timestamp: 1 } as never]);
		// usage appends + settings + tree: record CONTENT, not list shape.
		chatStore.appendTurnUsage(chat.id, { id: "t1", messageId: "m1", at: "2026-10-02T00:00:00.000Z", model: "x:y", steps: [] });
		chatStore.appendExtractionUsage(chat.id, { startedAt: 1, at: "2026-10-02T00:00:00.000Z", durationMs: 1, stages: { extractor: { model: "x:y", steps: [] }, auditor: { model: "x:y", steps: [] } } });
		chatStore.saveSettings(chat.id, {});
		chatStore.saveTree(chat.id, { nodes: [], edges: [], version: 1 });

		assert.equal(announces, 0, "the silence law: content writes never announce");
		off();
		chatStore.deleteChat(chat.id);
	});
});

it("the session list follows the active hybrid mode and restores each mode's pending card", async () => {
	const practiceMessages = assistedPractice.messages.slice(0, 2);
	const teachMessages = legacyRecall.messages.slice(0, 2);
	const history = [...teachMessages, ...practiceMessages];
	const chat = chatStore.createChat("Hybrid practice start", "practice", {
		selection: "practice", diagnosis: "active", checks: "adaptive",
		ownership: Object.fromEntries(teachMessages.map(message => [message.id, { owner: "teach" }])),
	});
	chatStore.saveMessages(chat.id, history);
	const legacyTeach = chatStore.createChat("Legacy teach");
	chatStore.saveMessages(legacyTeach.id, teachMessages);
	const legacyPractice = chatStore.createChat("Legacy practice", "practice");
	chatStore.saveMessages(legacyPractice.id, practiceMessages);
	const freshAuto = chatStore.createChat("Fresh Auto", undefined, { selection: "auto", diagnosis: "active", checks: "adaptive" });

	async function row(id = chat.id): Promise<ChatListItem> {
		const { chats } = await (await listChatsRoute()).json() as { chats: ChatListItem[] };
		return chats.find(item => item.id === id)!;
	}
	async function mode(selection: "auto" | "ilm" | "teach" | "practice") {
		const response = await patchHybrid(new Request(`http://localhost/api/chats/${chat.id}/hybrid`, {
			method: "PATCH", body: JSON.stringify({ selection }),
		}), { params: Promise.resolve({ id: chat.id }) });
		assert.equal(response.status, 200);
		return row();
	}
	let announcements = 0;
	const unsubscribe = subscribe(event => { if (event.type === "chats-changed") announcements++; });
	try {
		const initial = await row();
		assert.equal(initial.activeMode, "practice");
		assert.equal(initial.pendingProblem, true);
		assert.equal(initial.pendingQuestion, false);

		const teach = await mode("teach");
		assert.equal(teach.activeMode, "teach");
		assert.equal(teach.pendingQuestion, true);
		assert.equal(teach.pendingProblem, false);

		const ilm = await mode("ilm");
		assert.equal(ilm.activeMode, "ilm");
		assert.equal(ilm.kind, "practice");
		assert.equal(ilm.pendingQuestion, false);
		assert.equal(ilm.pendingProblem, false);

		assert.equal((await mode("practice")).pendingProblem, true);
		const auto = await mode("auto");
		assert.equal(auto.activeMode, "practice");
		assert.equal(auto.updatedAt, initial.updatedAt);
		assert.deepEqual(chatStore.getChat(chat.id)?.messages, history);
		assert.equal(announcements, 3);

		assert.equal((await row(freshAuto.id)).activeMode, "ilm");
		const oldTeach = await row(legacyTeach.id);
		assert.equal(oldTeach.activeMode, undefined);
		assert.equal(oldTeach.kind, "teach");
		assert.equal(oldTeach.pendingQuestion, true);
		const oldPractice = await row(legacyPractice.id);
		assert.equal(oldPractice.activeMode, undefined);
		assert.equal(oldPractice.kind, "practice");
		assert.equal(oldPractice.pendingProblem, true);
	} finally {
		unsubscribe();
	}
});

it("only a pending chat accepts an agent title, even when a manual rename races the agent", async () => {
	const start = async () => {
		const response = await startChat(new Request("http://localhost/api/chats", {
			method: "POST", body: JSON.stringify({ title: "Hilf mir" }),
		}));
		return (await response.json()).id as string;
	};
	const id = await start();
	chatStore.renameChat(id, "Regelbarkeit", "agent");
	chatStore.renameChat(id, "Anderes Thema", "agent");
	assert.equal(chatStore.getChat(id)?.title, "Regelbarkeit");
	const manual = await start();
	chatStore.renameChat(manual, "Eigener Titel");
	chatStore.renameChat(manual, "Regelbarkeit", "agent");
	assert.equal(chatStore.getChat(manual)?.title, "Eigener Titel");
});
