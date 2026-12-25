import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatDrafts } from "../components/chat-drafts.ts";
import { FollowUpQueue } from "../components/follow-up-queue.tsx";
import { MAX_IMPORT_BODY_BYTES } from "../lib/notes-import-limits.ts";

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

async function stored(id: string) {
	const drafts = await reopen(id);
	const queue = mountQueue(drafts);
	drafts.field("composer").save("stored text");
	queue.add({ type: "text", text: "stored entry" });
	assert.equal(await drafts.flush(), true);
}
function flaky() {
	const state = { down: true, reads: 0 };
	const request: typeof fetch = async (url, init) => {
		if (!init?.method) {
			state.reads++;
			if (state.down) return new Response(null, { status: 500 });
		}
		return local(url, init);
	};
	return { state, request };
}

test("a temporary read failure sends nothing, says so, and recovers without overwriting stored work", async () => {
	const { id } = chatStore.createChat("Flaky");
	await stored(id);
	const { state, request } = flaky();
	const drafts = new ChatDrafts(id, request);
	await drafts.load();
	const queue = mountQueue(drafts);
	drafts.field("composer").save("typed");
	queue.add({ type: "text", text: "queued" });
	let posted = 0;
	const post = async (_input: unknown, accept: () => void) => { posted++; accept(); return true; };
	await queue.deliver(queue.snapshot().entries[0]!, post);
	assert.equal(posted, 0);
	assert.match(queue.snapshot().reason!, /^Nicht gesendet/);
	await new Promise(resolve => setTimeout(resolve, 200)); // the one throttled retry for the typing
	const reads = state.reads;
	await new Promise(resolve => setTimeout(resolve, 300));
	assert.equal(state.reads, reads, "no background retry loop");

	state.down = false;
	queue.resume();
	await queue.deliver(queue.snapshot().entries[0]!, post);
	assert.equal(posted, 0, "restored entries wait for confirmation");
	assert.equal(queue.snapshot().paused, true);
	assert.equal(await drafts.flush(), true);
	assert.equal(drafts.error, undefined);
	assert.equal(drafts.field("composer").text, "stored text\n\ntyped");
	const after = await reopen(id);
	assert.equal(after.field("composer").text, "stored text\n\ntyped");
	assert.deepEqual(mountQueue(after).snapshot().entries.map(e => e.input.text), ["stored entry", "queued"]);
});

test("saving or subscribing again retries a failed read", async () => {
	const { id } = chatStore.createChat("Retry");
	await stored(id);
	for (const trigger of [(d: ChatDrafts) => d.field("side:x").save("x"), (d: ChatDrafts) => d.subscribe(() => {})]) {
		const { state, request } = flaky();
		const drafts = new ChatDrafts(id, request);
		await drafts.load();
		state.down = false;
		trigger(drafts);
		assert.equal(await drafts.flush(), true);
		assert.equal(drafts.field("composer").text, "stored text");
	}
});

test("a missing image or one defective field leaves the other drafts usable and intact", async () => {
	const { id } = chatStore.createChat("Damaged");
	const first = await reopen(id);
	const queue = mountQueue(first);
	first.field("composer").save("with image");
	queue.add({ type: "text", text: "entry", images: [image] });
	first.field("side:ok").save("intact");
	assert.equal(await first.flush(), true);
	const dir = join(directory, "drafts", id);
	for (const token of Object.keys(readChatDrafts(id)!.media)) rmSync(join(dir, token));
	const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
	const broken = { revision: "0".repeat(32), payload: "{", media: [] };
	index.fields.push(["side:broken", broken]);
	writeFileSync(join(dir, "index.json.tmp"), JSON.stringify(index));
	renameSync(join(dir, "index.json.tmp"), join(dir, "index.json"));

	const drafts = new ChatDrafts(id, local);
	await drafts.load();
	assert.equal(drafts.field("composer").text, "with image");
	assert.equal(drafts.field("side:ok").text, "intact");
	const restored = mountQueue(drafts);
	assert.deepEqual(restored.snapshot().entries.map(e => e.input), [{ type: "text", text: "entry", images: [] }]);
	assert.match(drafts.error!, /Bild.*fehlt/);
	assert.match(drafts.error!, /beschädigt/);
	drafts.field("composer").save("edited");
	assert.equal(await drafts.flush(), true);
	assert.match(drafts.error!, /beschädigt/, "the notice survives a successful save");
	const fields = new Map(readChatDrafts(id)!.fields);
	assert.deepEqual(fields.get("side:broken"), broken);
	assert.equal(JSON.parse(fields.get("composer")!.payload).text, "edited");
});

test("a missing named attachment is named while its text survives", async () => {
	const { id } = chatStore.createChat("Named");
	const record = { revision: "1".repeat(32), media: ["2".repeat(32)], payload: JSON.stringify({ text: "kept", images: [{ name: "skizze.gif", type: "image/gif", token: "2".repeat(32) }] }) };
	mkdirSync(join(directory, "drafts", id), { recursive: true });
	writeFileSync(join(directory, "drafts", id, "index.json"), JSON.stringify({ version: 1, fields: [["composer", record]] }));
	const drafts = new ChatDrafts(id, local);
	await drafts.load();
	assert.equal(drafts.field("composer").text, "kept");
	assert.match(drafts.error!, /skizze\.gif/);
});

function writeIndex(id: string, fields: unknown[], media: Record<string, string> = {}) {
	const dir = join(directory, "drafts", id);
	mkdirSync(dir, { recursive: true });
	for (const [token, bytes] of Object.entries(media)) writeFileSync(join(dir, token), bytes);
	writeFileSync(join(dir, "index.json"), JSON.stringify({ version: 1, fields }));
}
const record = (payload: unknown, media: string[] = []) => ({ revision: "3".repeat(32), media, payload: JSON.stringify(payload) });

test("a late read keeps a stored image even when old and new together exceed the send limit", async t => {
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
	const { id } = chatStore.createChat("Large");
	const size = Math.floor(MAX_IMPORT_BODY_BYTES * 0.45);
	const token = "4".repeat(32);
	writeIndex(id, [["composer", record({ text: "", images: [{ name: "alt.gif", type: "image/gif", token }] }, [token])]],
		{ [token]: Buffer.alloc(size).toString("base64") });
	const { state, request } = flaky();
	const drafts = new ChatDrafts(id, request);
	await drafts.load();
	drafts.field("composer").images.add([new File([Buffer.alloc(size)], "neu.gif", { type: "image/gif" })]);
	state.down = false;
	assert.equal(await drafts.flush(), true, drafts.error);
	assert.equal(existsSync(join(directory, "drafts", id, token)), true);
	assert.deepEqual((await reopen(id)).field("composer").images.images.map(i => i.file.name), ["alt.gif"]);
	assert.match(drafts.error!, /zu gross.*neu\.gif/);
});

test("a subscribed queue never posts in the delivery that restores earlier entries", async () => {
	const { id } = chatStore.createChat("Twice");
	await stored(id);
	const { state, request } = flaky();
	const drafts = new ChatDrafts(id, request);
	await drafts.load();
	const queue = mountQueue(drafts);
	queue.add({ type: "text", text: "queued" });
	await new Promise(resolve => setTimeout(resolve, 20));
	state.down = false;
	let posted = 0;
	const post = async () => { posted++; return new Promise<boolean>(() => {}); };
	queue.pause(); // "Jetzt senden" on a paused queue
	const entry = queue.snapshot().entries[0]!;
	void queue.deliver(entry, post);
	void queue.deliver(entry, post);
	await new Promise(resolve => setTimeout(resolve, 50));
	assert.equal(posted, 0);
	assert.equal(queue.snapshot().sending, undefined);
	assert.equal(queue.snapshot().paused, true);
	assert.match(queue.snapshot().reason!, /^Nicht gesendet/);
	assert.deepEqual(queue.snapshot().entries.map(e => e.input.text), ["stored entry", "queued"]);
});

test("changing one start option after a failed read keeps the stored choices", async () => {
	const { id } = chatStore.createChat("Choices");
	writeIndex(id, [["composer", record({ text: "", images: [], data: { entryMode: "teach", picks: [{ id: "a" }], thinking: "stored", twf: "off" } })]]);
	const { state, request } = flaky();
	const drafts = new ChatDrafts(id, request);
	await drafts.load();
	drafts.field("composer").setData({ twf: "on", thinking: "" });
	state.down = false;
	assert.equal(await drafts.flush(), true);
	const expected = { entryMode: "teach", picks: [{ id: "a" }], thinking: "stored", twf: "on" };
	assert.deepEqual(drafts.field("composer").data(), expected);
	assert.deepEqual((await reopen(id)).field("composer").data(), expected);
});

test("new input replaces a defective record, and a null record blocks nothing", async () => {
	const { id } = chatStore.createChat("Null");
	writeIndex(id, [["side:null", null], ["side:broken", { revision: "3".repeat(32), media: [], payload: "{" }]]);
	const drafts = new ChatDrafts(id, local);
	await drafts.load();
	assert.match(drafts.error!, /ersetzen/);
	drafts.field("composer").save("other");
	assert.equal(await drafts.flush(), true);
	drafts.field("side:broken").save("fresh");
	drafts.field("side:null").save("also fresh");
	assert.equal(await drafts.flush(), true);
	const after = await reopen(id);
	assert.equal(after.field("side:broken").text, "fresh");
	assert.equal(after.field("side:null").text, "also fresh");
});
