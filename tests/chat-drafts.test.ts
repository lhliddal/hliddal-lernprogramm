import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatDrafts } from "../components/chat-drafts.ts";
import { FollowUpQueue } from "../components/follow-up-queue.tsx";

const directory = mkdtempSync(join(tmpdir(), "lh-private-drafts-"));
process.env.LH_DATA_DIR = directory;
const { chatStore } = await import("../src/store/chats.ts");
const { readChatDrafts, patchChatDrafts } = await import("../src/store/chat-drafts.ts");
after(() => rmSync(directory, { recursive: true, force: true }));

// Recreate the renderer and all its JS objects between reads. The only
// bridge is the production local filesystem adapter in the temporary profile.
const local: typeof fetch = async (url, init) => {
	const id = String(url).split("/").at(-1)!;
	if (init?.method === "PUT") return new Response(null, { status: patchChatDrafts(id, JSON.parse(String(init.body))) });
	const snapshot = readChatDrafts(id);
	return snapshot ? Response.json(snapshot) : new Response(null, { status: 404 });
};
async function reopen(id: string) {
	const drafts = new ChatDrafts(id, local);
	await drafts.load();
	assert.equal(drafts.error, undefined);
	return drafts;
}
function mountQueue(drafts: ChatDrafts, key?: string) {
	const queue = new FollowUpQueue(drafts, key);
	queue.subscribe(() => {});
	return queue;
}

const data = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const image = { type: "image" as const, mimeType: "image/gif", data };
const file = (name: string) => new File([Buffer.from(data, "base64")], name, { type: image.mimeType });

test("private drafts recover files, selection sets and an optimistic send without modifying history", async t => {
	const original = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
	t.after(() => {
		if (original) Object.defineProperty(globalThis, "FileReader", original);
		else Reflect.deleteProperty(globalThis, "FileReader");
	});
	Object.defineProperty(globalThis, "FileReader", { configurable: true, value: class {
		result?: string;
		onloadend?: () => void;
		async readAsDataURL(file: File) {
			this.result = "data:" + file.type + ";base64," + Buffer.from(await file.arrayBuffer()).toString("base64");
			this.onloadend?.();
		}
	} });
	const chat = chatStore.createChat("Synthetic");
	const first = await reopen(chat.id);
	const composing = first.field("composer");
	composing.save("first");
	composing.images.add([file("one.gif")]);
	first.field("question:pose").setData({ selected: new Set([0, 3]) });
	assert.equal(await first.flush(), true);
	const originalMedia = Object.keys(readChatDrafts(chat.id)!.media);
	const captured = composing.images.capture(() => {});
	const settle = composing.preview();
	composing.save("");
	composing.save("new draft");
	composing.images.add([file("two.gif")]);
	assert.equal(await first.flush(), true);
	const snapshot = readChatDrafts(chat.id)!;
	assert.deepEqual(Object.keys(snapshot.media).slice(0, 1), originalMedia, "previous image is still referenced");
	assert.equal(JSON.stringify(snapshot.fields).includes(data), false);
	const recovery = await reopen(chat.id);
	const recovered = recovery.field("composer");
	assert.equal(recovered.text, "first\n\nnew draft");
	assert.deepEqual(recovered.images.images.map(image => image.file.name), ["one.gif", "two.gif"]);
	assert.equal(Buffer.from(await recovered.images.images[0]!.file.arrayBuffer()).toString("base64"), data);
	assert.deepEqual(recovery.field("question:pose").data(), { selected: new Set([0, 3]) });
	assert.equal((await reopen(chatStore.createChat("Other").id)).field("composer").text, "");
	assert.deepEqual(chatStore.getChat(chat.id)?.messages, []);
	settle(true);
	captured.accepted();
	await first.flush();
	const accepted = (await reopen(chat.id)).field("composer");
	assert.equal(accepted.text, "new draft");
	assert.deepEqual(accepted.images.images.map(image => image.file.name), ["two.gif"]);
	assert.equal(Object.keys(readChatDrafts(chat.id)!.media).length, 1);
	assert.equal(chatStore.deleteChat(chat.id), true);
	assert.equal(existsSync(join(directory, "drafts", chat.id)), false);
	composing.save("old window after deletion");
	assert.equal(await first.flush(), false);
	assert.equal(existsSync(join(directory, "drafts", chat.id)), false);
});

test("restored main and side queues stay paused, survive refusal, and only the accepting window removes work", async () => {
	const { id } = chatStore.createChat("Queue");
	const first = await reopen(id);
	const main = mountQueue(first);
	const side = mountQueue(first, "queue:side_question");
	const sideData = { requestId: "ask_a", passage: { text: "quoted", sourceMessageId: "source" } };
	side.add({ type: "text", text: "question", side: sideData });
	first.field("composer").save("new");
	await first.flush();
	main.add({ type: "text", text: "first" });
	main.add({ type: "text", text: "image", images: [image] });
	main.move(main.snapshot().entries[1]!, -1);
	main.edit(main.snapshot().entries[0]!, "new");
	first.field("composer").save("");
	await first.flush();

	const second = await reopen(id);
	const restored = mountQueue(second);
	assert.equal(second.field("composer").text, "");
	assert.equal(restored.snapshot().paused, true);
	assert.equal(restored.snapshot().sending, undefined);
	assert.deepEqual(restored.snapshot().entries.map(e => e.input.text), ["new", "first"]);
	assert.deepEqual(restored.snapshot().entries[0]!.input.images, [image]);
	const restoredSide = mountQueue(second, "queue:side_question");
	assert.equal(restoredSide.snapshot().paused, true);
	assert.deepEqual(restoredSide.snapshot().entries[0]!.input.side, sideData);
	assert.deepEqual(mountQueue(second, "queue:other").snapshot().entries, []);

	restored.resume();
	await restored.deliver(restored.snapshot().entries[0]!, async () => false);
	assert.equal(restored.snapshot().paused, true);
	const third = await reopen(id);
	const retry = mountQueue(third);
	assert.equal(retry.snapshot().entries.length, 2);
	const stale = mountQueue(await reopen(id));
	await Promise.all([retry, stale].map(queue => queue.deliver(queue.snapshot().entries[0]!, async (_input, accept) => {
		accept();
		return true;
	})));
	assert.equal(retry.snapshot().entries.length + stale.snapshot().entries.length, 3, "one claim wins");
	const after = await reopen(id);
	assert.deepEqual(mountQueue(after).snapshot().entries.map(e => e.input.text), ["first"]);
	assert.equal(Object.keys(readChatDrafts(id)!.media).length, 0);
});

test("an unacknowledged preview can be refused, and stale windows can edit different fields independently", async () => {
	const home = await reopen("home");
	const draft = home.field("composer");
	draft.save("sent");
	const settle = draft.preview();
	draft.save("");
	draft.save("additional text");
	settle(false);
	assert.equal(draft.text, "sent\n\nadditional text");
	await home.flush();
	assert.equal((await reopen("home")).field("composer").text, draft.text);
	const background = await reopen("home");
	draft.save("changed");
	background.field("side:separate").save("other");
	assert.deepEqual(await Promise.all([home.flush(), background.flush()]), [true, true]);
	background.field("composer").save("stale");
	assert.equal(await background.flush(), false);
	assert.match(background.error!, /anderen Fenster/);
	const current = await reopen("home");
	assert.equal(current.field("composer").text, "changed");
	assert.equal(current.field("side:separate").text, "other");
	for (const source of ["new", "new-practice", "new-isolated"]) {
		const drafts = await reopen(source);
		assert.equal(drafts.field("composer").text, "");
		drafts.field("composer").save(source);
		assert.equal(await drafts.flush(), true);
	}
});
