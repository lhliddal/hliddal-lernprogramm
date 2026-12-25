import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxProvider, getCurrentSystemPrompt, getCurrentTools, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

test("empty subject start prepares the first ILM question with the same model session and prefix, outside learner history", async t => {
	// Install the data seams before importing the application. Exercise both
	// route handlers with Pi's in-memory provider and simulated prompt cache.
	const root = await realpath(await mkdtemp(join(tmpdir(), "lh-session-preparation-")));
	process.env.LH_DATA_DIR = root;
	process.env.LH_AUTH_FILE = join(root, "auth.json");
	const fetch = globalThis.fetch;
	globalThis.fetch = async () => { throw new Error("Unexpected network in session preparation test"); };
	t.after(async () => { globalThis.fetch = fetch; await rm(root, { recursive: true, force: true }); });
	const { POST: create } = await import("../app/api/chats/route.ts");
	const { POST: chat } = await import("../app/api/chat/route.ts");
	const { initializePlugins, runningTurn, stores } = await import("../src/server/index.ts");
	const { piModels } = await import("../src/agent/models.ts");
	const { composeIlmInstructions, LIMITED_HELP_REMINDER, referenceReminder } = await import("../src/agent/ilm/instructions.ts");
	const path = join(root, "summary.pdf");
	await writeFile(path, tinyPdf([{ runs: [
		{ text: "1. Mechanik", x: 30, y: 700, size: 18 },
		{ text: "a bezeichnet die Beschleunigung", x: 30, y: 640 },
		{ text: "F = ma", x: 30, y: 580 },
	] }]));
	await writeFile(join(root, "subjects.json"), JSON.stringify([
		{ id: "physics", title: "Physik", semester: "", sources: [{ kind: "pdf", label: "ZSF", path }] },
	]));
	const faux = fauxProvider({ provider: "offline-preparation", models: [{ id: "fixture" }] });
	const { provider, id } = faux.getModel();
	piModels().setProvider(faux.provider);
	t.after(() => { piModels().deleteProvider(provider); });
	stores.settingsStore.writeSettings({
		version: 1, graph: { enabled: false },
		models: { strong: { model: { provider, id }, thinkingLevel: "off", cacheRetention: "long" } },
	});
	await initializePlugins();
	const calls: { at: number; system: string; tools: string; body: string; session?: string; retention?: string; toolsOff: boolean }[] = [];
	const reply = (text: string): FauxResponseFactory => ({ messages }, options) => {
		calls.push({
			at: performance.now(), session: options?.sessionId, retention: options?.cacheRetention,
			system: getCurrentSystemPrompt(messages), tools: JSON.stringify(getCurrentTools(messages)), toolsOff: options?.toolChoice === "none",
			body: JSON.stringify(messages.filter(m => m.role !== "system")),
		});
		return fauxAssistantMessage(text);
	};
	const note = "Kapitel 1, Seite 1, F = ma";
	const question = "Was bedeutet a?";
	const answer = reply("a ist die Beschleunigung.");
	faux.setResponses([reply("ORIENTIERUNG: " + note), answer, answer]);
	const hybrid = { subject: "physics", selection: "ilm" };
	const post = (url: string, body: unknown) => new Request("http://test/api/" + url, {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
	});
	async function ask(chatId: string) {
		const start = performance.now();
		const response = await chat(post("chat", { chatId, input: { type: "text", text: question } }));
		assert.equal(response.status, 200, await response.text());
		const turn = runningTurn(chatId);
		if (turn) await new Response(turn.subscribe()).text();
		const end = performance.now();
		const record = stores.chatStore.getChat(chatId)!;
		assert.deepEqual(record.messages.map(m => m.role), ["user", "assistant"]);
		assert.ok(!JSON.stringify(record.messages).includes(note));
		return { start, end, record };
	}

	const start = performance.now();
	const prepared = await create(post("chats", { prepare: true, title: "", hybrid }));
	assert.equal(prepared.status, 200);
	const { id: chatId, preparation } = await prepared.json();
	const ready = performance.now();
	assert.equal(preparation, undefined);
	assert.equal(calls.length, 1);
	const empty = stores.chatStore.getChat(chatId)!;
	assert.deepEqual(empty.messages, []);
	assert.equal(empty.turns?.[0]?.kind, "preparation");
	const first = await ask(chatId);
	assert.equal(calls.length, 2);
	const [warmup, actual] = calls;
	assert.ok(warmup && actual);
	assert.equal(warmup.session, chatId);
	assert.equal(actual.session, chatId);
	assert.equal(warmup.retention, "long");
	assert.equal(actual.retention, "long");
	assert.ok(warmup.system.includes(composeIlmInstructions()));
	assert.ok(warmup.system === actual.system, "the full ILM and subject instructions must match");
	assert.ok(warmup.tools === actual.tools, "the tool declarations must match");
	assert.ok(warmup.toolsOff, "preparation must not invoke tools");
	assert.match(warmup.body, /Sitzungsvorbereitung/);
	assert.match(warmup.body, /1\. Mechanik/);
	assert.match(warmup.body, /F = ma/);
	assert.ok(!warmup.body.includes(path));
	assert.ok(actual.body.includes(question) && actual.body.includes(note));
	assert.doesNotMatch(actual.body, /1\. Mechanik/);
	const turn = first.record.turns?.[1];
	assert.ok(turn?.firstTextMs !== undefined && turn.firstTextMs >= 0);
	assert.ok(turn.durationMs !== undefined && turn.firstTextMs <= turn.durationMs);
	assert.ok(turn.durationMs <= Math.ceil(first.end - first.start));
	const cacheRead = turn.steps[0]?.cacheReadTokens ?? 0;
	assert.ok(cacheRead > 0, "Pi should recognize the shared prefix in its simulated cache");

	// Naming the chat must not change the cached prefix. The request to name it
	// and the help limit accompany only the turns they belong to.
	assert.match(actual.body, /set_chat_topic/);
	stores.chatStore.renameChat(chatId, "Beschleunigung", "agent");
	faux.setResponses([answer]);
	const second = await chat(post("chat", { chatId, input: { type: "text", text: "Warum ist mein Vorzeichen falsch, TWF" } }));
	assert.equal(second.status, 200, await second.text());
	const secondTurn = runningTurn(chatId);
	if (secondTurn) await new Response(secondTurn.subscribe()).text();
	const named = calls.pop();
	assert.ok(named);
	assert.ok(named.system === actual.system, "naming the chat must keep the system prompt");
	assert.ok(named.tools === actual.tools, "naming the chat must keep the tool declarations");
	assert.doesNotMatch(named.body, /set_chat_topic/);
	const cue = (text: string) => JSON.stringify(text).slice(1, -1);
	assert.ok(actual.body.includes(cue(referenceReminder())) && !actual.body.includes(cue(LIMITED_HELP_REMINDER)));
	assert.ok(named.body.includes(cue(LIMITED_HELP_REMINDER)) && !named.body.includes(cue(referenceReminder())));
	assert.ok(!JSON.stringify(stores.chatStore.getChat(chatId)!.messages).includes(cue(LIMITED_HELP_REMINDER)));
	faux.setResponses([answer]);

	const ordinary = await create(post("chats", { title: question, hybrid }));
	assert.equal(ordinary.status, 200);
	const other = await ordinary.json();
	assert.equal(calls.length, 2);
	const direct = await ask(other.id);
	assert.equal(calls.length, 3);
	const standalone = calls[2];
	assert.ok(standalone);
	assert.equal(standalone.session, other.id);
	assert.ok(!standalone.body.includes(note));
	assert.equal(direct.record.turns?.[0]?.steps[0]?.cacheReadTokens, 0);

	// A replacement at the same path must invalidate the old note.
	const { subjectContext } = await import("../src/agent/subjects.ts");
	const { preparedOrientation } = await import("../src/server/session-preparation.ts");
	await writeFile(path, tinyPdf([{ runs: [{ text: "2. Optik", x: 30, y: 700 }] }]));
	assert.equal(preparedOrientation(chatId, (await subjectContext("physics")).prompt), undefined);
	faux.setResponses([reply("Ungefragte Lektion")]);
	const failed = await (await create(post("chats", { prepare: true, title: "", hybrid }))).json();
	assert.match(failed.preparation, /Fachvorbereitung fehlgeschlagen/);
	assert.deepEqual(stores.chatStore.getChat(failed.id)?.messages, []);

	// Descriptive only. No provider latency, inference, browser or network.
	const times = (start: number, model: number, end: number) => `${(model - start).toFixed(1)}/${(end - start).toFixed(1)} ms`;
	t.diagnostic([
		`Offline route to model/finish: preparation ${times(start, warmup.at, ready)}`,
		`first question ${times(first.start, actual.at, first.end)}`,
		`separate direct question ${times(direct.start, standalone.at, direct.end)}`,
		`identical system chars: ${actual.system.length}, simulated cache read: ${cacheRead} tokens.`,
	].join(", "));
});
