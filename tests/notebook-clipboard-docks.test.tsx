import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import { QuestionDock } from "../components/question-dock.tsx";
import { FollowUpQueue, FollowUps } from "../components/follow-up-queue.tsx";
import { Chat } from "../components/chat.tsx";
import { ChatSessionComposer } from "../components/composer.tsx";
import { PluginComposer } from "../components/plugin-composer.tsx";
import { useLearnerImageClipboard } from "../components/learner-image-clipboard.tsx";
import { emptyDraftFetch, mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { PracticeDock } from "../components/practice-dock.tsx";
import { SessionModel } from "../components/session-core.ts";
import { PluginSubmissionRunner } from "../components/plugin-submission-runner.ts";
import { builtinClipboardSubmission, encodeClipboardImages, submissionImages, type BuiltinSubmissionCapture, type CaptureClipboardSubmission, type RestoreClearedThinking } from "../components/plugin-submission-adapters.ts";
import { buildAnswer, newUserMessage, pendingQuestionOf, toClientQuestion, validatePluginBuiltinSubmissionAnswer, type ChatInput, type LhMessage, type PluginSubmissionTarget, type QuizToolInput, type UserSteerInput } from "../src/core/index.ts";

// A small, ordinary 1x1 GIF; the DOM harness exercises native paste and the
// preparation/transport boundary, not browser image decoding or model quality.
const imageData = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const photo = (name: string) => new File([Buffer.from(imageData, "base64")], name, { type: "image/gif" });
class FixtureFileReader {
	result: string | null = null;
	onloadend?: () => void;
	private cancelled = false;
	readAsDataURL(file: File) {
		void file.arrayBuffer().then(buffer => {
			if (this.cancelled) return;
			const data = file.name === "invalid.gif" ? "%" : Buffer.from(buffer).toString("base64");
			this.result = `data:${file.type};base64,${data}`;
			this.onloadend?.();
		});
	}
	abort() { this.cancelled = true; this.onloadend?.(); }
}

function fixture() {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	const previous = new Map<string, PropertyDescriptor | undefined>();
	for (const [key, value] of Object.entries({ React, fetch: emptyDraftFetch, window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, FileReader: FixtureFileReader, IS_REACT_ACT_ENVIRONMENT: true })) {
		previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const host = document.getElementById("root")!;
	const root = createRoot(host);
	return {
		host, root,
		async paste(field: Element, file: File, text = "") {
			const event = new dom.window.Event("paste", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: { files: [file], items: [{ kind: "file", type: file.type, getAsFile: () => file }], getData: (type: string) => type === "text/plain" ? text : "" } });
			await act(async () => { field.dispatchEvent(event); });
			assert.equal(event.defaultPrevented, true);
		},
		async close() {
			await act(async () => root.unmount());
			for (const [key, descriptor] of previous) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
		},
	};
}

const quiz = (question: string): QuizToolInput => ({ type: "check", nodeId: "fixture", question, options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], correctAnswer: "yes", explanation: "Yes is correct." });
const thumbLabels = (host: HTMLElement) => Array.from(host.querySelectorAll('[data-testid="pending-images"] img')).map(img => img.getAttribute("alt"));
const editor = (host: HTMLElement) => host.querySelector('[data-file-path-input]')!;
const submitButton = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;

test("select dock keeps mixed text, requires selection, and routes pasted work to thinking; optimistic sibling swap restores the refused draft", async () => {
	const f = fixture();
	const messages: LhMessage[] = [{ id: "question-batch", role: "assistant", content: [
		{ type: "toolCall", id: "a", name: "quiz", arguments: quiz("First?") },
		{ type: "toolCall", id: "b", name: "quiz", arguments: quiz("Second?") },
	], stopReason: "toolUse", timestamp: 1 } as unknown as LhMessage];
	let refuse!: (response: Response) => void;
	const response = new Promise<Response>(resolve => { refuse = resolve; });
	const model = new SessionModel({ chatId: "fixture", initialMessages: messages, fetch: async url => String(url) === "/api/chat" ? response : Response.json({ messages, turnInFlight: false }) });
	let capture: BuiltinSubmissionCapture | undefined;
	const render = () => {
		const pending = pendingQuestionOf(model.getState().nativeMessages);
		f.root.render(pending ? <QuestionDock key={pending.key} toolName="quiz" toolCallId={pending.toolCallId} input={pending.input as QuizToolInput} expanded dictationClaim={false} onExpand={() => {}} onSubmit={() => assert.fail("preparation required")}
			initialDraft={model.questionDraft(pending.key)?.form} onSaveDraft={form => model.saveQuestionDraft(pending.key, { form })} imageDraft={model.questionImageDraft(pending.key)} onPrepareSubmission={next => { capture = next; }} /> : null);
	};
	model.onChange = render;
	try {
		await act(async () => render());
		const pending = pendingQuestionOf(model.getState().nativeMessages)!;
		assert.equal(pending.key, "a");
		await f.paste(editor(f.host), photo("steps.gif"));
		assert.deepEqual(thumbLabels(f.host), ["steps.gif"]);
		assert.equal(submitButton(f.host).disabled, true, "an image alone cannot answer a select question");
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.equal(capture, undefined);
		await f.paste(editor(f.host), photo("extra.gif"), "My reasoning");
		assert.equal(editor(f.host).textContent, "My reasoning");
		assert.deepEqual(thumbLabels(f.host), ["steps.gif", "extra.gif"]);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="extra.gif entfernen"]')!.click());
		assert.equal(submitButton(f.host).disabled, true);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[role="radio"]')!.click());
		assert.equal(submitButton(f.host).disabled, false);
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.ok(capture);
		const captured = capture as BuiltinSubmissionCapture;
		const target: PluginSubmissionTarget = { type: "answer", sessionId: "fixture", sessionKind: "teaching", surfaceTarget: {} as never, channels: ["answer", "thinking"], question: { ...toClientQuestion(captured.question), occurrence: { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool } } };
		const attempt = new PluginSubmissionRunner().begin(target, [], captured.isCurrent)!;
		const clipboard = captured.captureImages!();
		const prepared = await attempt.prepare(await attempt.finalize(() => builtinClipboardSubmission(captured.question, captured.capture(), "", clipboard.files, attempt.signal)), messages);
		assert.equal(prepared?.type, "answer");
		if (prepared?.type !== "answer") assert.fail("expected answer");
		const images = submissionImages(prepared, target.channels);
		assert.deepEqual(images, { thinking: [{ type: "image", mimeType: "image/gif", data: imageData }] });
		assert.equal(prepared.thinking.text, "My reasoning");
		const answer = buildAnswer(captured.question, { ...validatePluginBuiltinSubmissionAnswer(captured.question, prepared.answer), thinking: prepared.thinking.text }, pending.tool);
		attempt.deliver();
		let send!: Promise<boolean>;
		await act(async () => { send = model.send({ type: "answer", toolCallId: pending.toolCallId, occurrence: target.question.occurrence, answer: { ...answer, images } }, () => { clipboard.accepted(); attempt.accepted(); }, pending.key, attempt.refused); });
		assert.equal(pendingQuestionOf(model.getState().nativeMessages)?.key, "b");
		assert.deepEqual(thumbLabels(f.host), [], "second question never inherits the first's attachments");
		await f.paste(editor(f.host), photo("second.gif"));
		await act(async () => { refuse(new Response("refused", { status: 400 })); assert.equal(await send, false); });
		assert.equal(pendingQuestionOf(model.getState().nativeMessages)?.key, "a");
		assert.deepEqual(thumbLabels(f.host), ["steps.gif"]);
		assert.equal(editor(f.host).textContent, "My reasoning");
		assert.ok(f.host.querySelector('[role="radio"][aria-checked="true"]'));
	} finally { model.onChange = undefined; await f.close(); }
});

test("open native answer can send just the image on the answer channel", async () => {
	const f = fixture();
	let capture: BuiltinSubmissionCapture | undefined;
	try {
		await act(async () => f.root.render(<QuestionDock toolName="recall" toolCallId="recall" input={{ question: "Derive it", correctAnswer: "Proof" }} expanded dictationClaim={false} onExpand={() => {}} onSubmit={() => assert.fail("prepare")}
			onPrepareSubmission={next => { capture = next; }} />));
		assert.equal(submitButton(f.host).disabled, true);
		await f.paste(editor(f.host), photo("proof.gif"));
		assert.equal(submitButton(f.host).disabled, false);
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.ok(capture);
		const next = capture as BuiltinSubmissionCapture;
		const prepared = await builtinClipboardSubmission(next.question, next.capture(), "", next.captureImages!().files, new AbortController().signal);
		if (prepared.type !== "answer") assert.fail("expected answer");
		assert.doesNotThrow(() => validatePluginBuiltinSubmissionAnswer(next.question, prepared.answer));
		assert.deepEqual(submissionImages(prepared, ["answer", "thinking"]), { answer: [{ type: "image", mimeType: "image/gif", data: imageData }] });
	} finally { await f.close(); }
});

test("native practice preserves later edits and restores optimistically cleared work on refusal", async () => {
	const f = fixture();
	type ThinkingCapture = { text: () => string; files: CaptureClipboardSubmission; clear(captured: string): RestoreClearedThinking | void };
	let capture: ThinkingCapture | undefined;
	try {
		await act(async () => f.root.render(<PracticeDock problemCallId="problem" input={{ statement: "Work it out" }} expanded onExpand={() => {}} onSubmit={() => assert.fail("prepare")}
			onPrepareSubmission={(text, clear, files) => { capture = { text, clear, files: files! }; }} />));
		const button = f.host.querySelector<HTMLButtonElement>('[data-testid="practice-send"]')!;
		assert.equal(button.disabled, true);
		await f.paste(editor(f.host), photo("first.gif"));
		assert.equal(button.disabled, false);
		await act(async () => button.click());
		assert.ok(capture);
		const next = capture as ThinkingCapture;
		const target: PluginSubmissionTarget = { type: "thinking", sessionId: "fixture", sessionKind: "practice", surfaceTarget: {} as never, channels: ["content"], problem: { statement: "Work it out", occurrence: { messageId: "problem-pose", contentIndex: 0, toolCallId: "problem", toolName: "problem" } } };
		const attempt = new PluginSubmissionRunner().begin(target, [], () => true)!;
		// A finalization-time edit must be captured, while a later edit must
		// not be silently cleared by this attempt's acknowledgement.
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="first.gif entfernen"]')!.click());
		await f.paste(editor(f.host), photo("final.gif"));
		const snapshot = next.files();
		const text = next.text();
		assert.equal(text, "");
		const prepared = await attempt.prepare(await attempt.finalize(async () => ({ type: "thinking", content: { text, images: await encodeClipboardImages(snapshot.files, attempt.signal) } })), []);
		assert.deepEqual(prepared, { type: "thinking", content: { text: "", images: [{ type: "image", mimeType: "image/gif", data: imageData }] } });
		assert.equal(snapshot.files[0]?.name, "final.gif");
		await f.paste(editor(f.host), photo("newer.gif"), "new thinking");
		attempt.deliver();
		await act(async () => { next.clear(text); snapshot.accepted(); attempt.accepted(); });
		assert.deepEqual(thumbLabels(f.host), ["newer.gif"]);
		assert.equal(editor(f.host).textContent, "new thinking");

		await act(async () => button.click());
		const retry = capture as ThinkingCapture;
		const retryClipboard = retry.files();
		const retryText = retry.text();
		let restore: RestoreClearedThinking | void;
		await act(async () => { restore = retry.clear(retryText); retryClipboard.hide(); });
		assert.equal(editor(f.host).textContent, "");
		assert.deepEqual(thumbLabels(f.host), []);
		const field = editor(f.host);
		await f.paste(field, photo("next.gif"), "another thought ");
		let settled = false;
		await act(async () => {
			field.dispatchEvent(new window.Event("compositionstart"));
			field.textContent = "another thought 日本語";
			field.dispatchEvent(new window.Event("input"));
			restore?.(() => { settled = true; });
			retryClipboard.restore();
		});
		assert.equal(settled, false);
		assert.equal(field.textContent, "another thought 日本語");
		await act(async () => { field.dispatchEvent(new window.Event("compositionend")); });
		assert.equal(settled, true);
		assert.equal(field.textContent, "new thinking\n\nanother thought 日本語");
		assert.deepEqual(thumbLabels(f.host), ["newer.gif", "next.gif"]);
	} finally { await f.close(); }
});

test("learner composers treat images as sendable content rather than Next or Stop; plugin composers stay text-only", async () => {
	const f = fixture();
	let sends = 0, stops = 0, advances = 0;
	function Session({ busy }: { busy: boolean }) {
		const clipboard = useLearnerImageClipboard(true);
		return <ChatSessionComposer value="" revision={0} onChange={() => {}} sendAllowed dictationActive={false} busy={busy} nextProblem={!busy} onNext={() => advances++} onSend={() => sends++} onStop={() => stops++} clipboard={clipboard} />;
	}
	const submit = async () => act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
	try {
		await act(async () => f.root.render(<Session busy={false} />));
		assert.equal(submitButton(f.host).getAttribute("aria-label"), "Nächste Aufgabe");
		await f.paste(editor(f.host), photo("steps.gif"));
		assert.equal(submitButton(f.host).getAttribute("aria-label"), "Senden");
		await submit();
		assert.equal(sends, 1); assert.equal(advances, 0);
		await act(async () => f.root.render(<Session busy />));
		assert.equal(submitButton(f.host).getAttribute("aria-label"), "Einreihen");
		await submit(); assert.equal(sends, 2); assert.equal(stops, 0);
		await act(async () => f.host.querySelector<HTMLButtonElement>('[aria-label="steps.gif entfernen"]')!.click());
		assert.equal(submitButton(f.host).getAttribute("aria-label"), "Stopp");
		await submit(); assert.equal(stops, 1);
		await act(async () => f.root.render(<PluginComposer value="" onChange={() => {}} onSend={() => assert.fail("text-only composer")} />));
		const pluginField = f.host.querySelector('[role="textbox"]'); assert.ok(pluginField);
		await f.paste(pluginField, photo("ignored.gif"));
		assert.deepEqual(thumbLabels(f.host), []);
		assert.equal(submitButton(f.host).disabled, true);
	} finally { await f.close(); }
});

test("follow-ups can be reordered, edited and steered without disturbing the paused queue", async () => {
	const f = fixture();
	const queue = FollowUpQueue.forChat("queue-test");
	const sent: string[] = [];
	queue.add({ type: "text", text: "First" });
	queue.add({ type: "text", text: "Second" });
	const click = async (title: string) => act(async () => f.host.querySelector<HTMLButtonElement>(`[title="${title}"]`)!.click());
	try {
		await act(async () => f.root.render(<FollowUps queue={queue} busy blocked={false} failed={false}
			send={async () => assert.fail("busy")} steer={async (input, accepted) => { sent.push(input.text); accepted(); return true; }} />));
		await click("Nachricht in der Warteschlange nach hinten verschieben");
		await click("Nachricht bearbeiten");
		f.host.querySelector("textarea")!.value = "Correction";
		await act(async () => f.host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		await click("Jetzt eingreifen");
		assert.deepEqual(sent, ["Correction"]);
		await act(async () => queue.pause());
		const restored = FollowUpQueue.forChat("queue-test").snapshot();
		assert.ok(restored.paused);
		assert.deepEqual(restored.entries.map(entry => entry.input.text), ["First"]);
		await click("Nachricht entfernen");
		assert.equal(f.host.querySelector('[data-testid="follow-ups"]'), null);
	} finally { await f.close(); }
});

for (const busy of [false, true]) test(`production Chat ${busy ? "steers" : "sends"} clipboard images, retaining refusal and newer edits`, async () => {
	const messages: LhMessage[] = [{ ...fauxAssistantMessage("A synthetic lesson"), id: "lesson" }];
	const posts: (ChatInput | UserSteerInput)[] = [];
	let settle!: (response: Response) => void;
	let disconnect!: (error: Error) => void;
	let stopped = 0;
	let streamWriter!: ReadableStreamDefaultController<Uint8Array>;
	const stream = () => new ReadableStream<Uint8Array>({ start(controller) { streamWriter = controller; } });
	const model = { provider: "fixture", id: "fixture-model", name: "Fixture", input: ["text", "image"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
	const descriptors = new Map(Object.keys({ React, FileReader: FixtureFileReader, ResizeObserver: undefined }).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	Object.assign(globalThis, { React, FileReader: FixtureFileReader, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
	let mounted: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		mounted = await mountPluginChrome({ activate() {} }, <Chat chatId="one" title="Clipboard fixture" initialMessages={messages} initiallyInFlight={busy} initialConfigured />, {
			pathname: "/chat/one",
			prepareDom(dom) {
				const prototype = dom.window.HTMLElement.prototype;
				const changes = [[dom.window, "location"], [dom.window, "localStorage"], [prototype, "getAnimations"], [prototype, "offsetWidth"]].map(([object, key]) => ({ object: object as object, key: key as string, descriptor: Object.getOwnPropertyDescriptor(object, key as string) }));
				const values = new Map<string, string>();
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL("http://fixture/chat/one") });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
				Object.defineProperty(prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
				return () => { for (const { object, key, descriptor } of changes) { if (descriptor) Object.defineProperty(object, key, descriptor); else Reflect.deleteProperty(object, key); } };
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (url === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: model.provider, id: model.id } }])) });
				if (url === "/api/settings") return Response.json({});
				if (url === "/api/chats/one") return Response.json({ id: "one", messages, turnInFlight: busy });
				if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
				if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: busy });
				if (url === "/api/chats/one/stream") return new Response(stream());
				if (url === "/api/activity/abort") { stopped++; return Response.json({ ok: true }); }
				if ((url === "/api/chats/one/steer" || url === "/api/chat") && init?.method === "POST") {
					posts.push(JSON.parse(String(init.body)).input);
					return new Promise<Response>((resolve, reject) => { settle = resolve; disconnect = reject; });
				}
				assert.fail(`Unexpected fixture request: ${url}`);
			},
		});
		const host = mounted.document.body as unknown as HTMLElement;
		const field = () => host.querySelector<HTMLElement>('[data-testid="composer"] [data-file-path-input]')!;
		const form = () => host.querySelector<HTMLElement>('[data-testid="composer"]')!;
		const paste = async (file: File, text = "") => {
			const event = new window.Event("paste", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: { files: [file], items: [], getData: (type: string) => type === "text/plain" ? text : "" } });
			await act(async () => field().dispatchEvent(event));
		};
		const submit = async () => act(async () => busy
			? field().dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter", metaKey: true }))
			: form().dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		assert.equal(host.querySelector('[data-testid="dictation-toggle"]'), null);
		if (busy) {
			await paste(photo("queue.gif"));
			await act(async () => field().dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })));
			assert.equal(posts.length, 0);
			assert.match(host.querySelector('[data-testid="follow-ups"]')!.textContent!, /1 Bild/);
			assert.deepEqual(thumbLabels(host), []);
			await act(async () => host.querySelector<HTMLButtonElement>('[title="Nachricht entfernen"]')!.click());
		}
		const draft = busy ? "" : "A synthetic example";
		if (!busy) {
			await paste(photo("invalid.gif"), draft);
			await submit();
			assert.equal(posts.length, 0);
			assert.equal(field().textContent, draft);
			assert.deepEqual(thumbLabels(host), ["invalid.gif"]);
			assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /native base64/);
			await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="invalid.gif entfernen"]')!.click());
		}
		await paste(photo("first.gif"));
		assert.deepEqual(thumbLabels(host), ["first.gif"]);
		assert.equal(form().querySelector('button[type="submit"]')?.getAttribute("aria-label"), busy ? "Einreihen" : "Senden");
		await submit();
		assert.equal(posts.length, 1);
		const first = posts[0];
		assert.ok(first);
		assert.equal(first.type, busy ? "steer" : "text");
		if (first.type !== "text" && first.type !== "steer") assert.fail("expected native message");
		assert.equal(first.text, draft);
		assert.deepEqual(first.images, [{ type: "image", mimeType: "image/gif", data: imageData }]);
		if (!busy) {
			// The POST is still held; the optimistic transcript and composer move together.
			const row = host.querySelector('[data-testid="user-message"]');
			assert.ok(row);
			assert.ok(row.textContent?.includes(draft));
			assert.ok(row.querySelector('[data-testid="submitted-images"] img'));
			assert.equal(field().textContent, "");
			assert.deepEqual(thumbLabels(host), []);
		}
		await act(async () => settle(new Response("The selected model does not support images. Your input has been kept.", { status: 400 })));
		assert.equal(field().textContent, draft);
		assert.deepEqual(thumbLabels(host), ["first.gif"]);
		await submit(); assert.equal(posts.length, 2);
		if (!busy) {
			await paste(photo("queued.gif"), "Queued draft");
			// Queue the new draft before the first POST acknowledges, without
			// sharing its hidden attachment or aborting the current turn.
			assert.equal(form().querySelector('button[type="submit"]')?.getAttribute("aria-label"), "Einreihen");
			const enter = () => act(async () => field().dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })));
			await enter();
			const queue = host.querySelector('[data-testid="follow-ups"]')!;
			assert.match(queue.textContent!, /1 Bild.*Queued draft/);
			assert.equal(field().textContent, "");
			await enter();
			assert.equal(stopped, 0);
			assert.equal(posts.length, 2);
			await paste(photo("second.gif"), "Second draft");
			await act(async () => disconnect(new Error("Synthetic network loss")));
			assert.equal(field().textContent, `${draft}\n\nSecond draft`);
			assert.match(queue.textContent!, /Warteschlange pausiert.*Queued draft/);
			await act(async () => queue.querySelector<HTMLButtonElement>('[title="Nachricht entfernen"]')!.click());
			assert.deepEqual(thumbLabels(host), ["first.gif", "second.gif"]);
			assert.equal(posts.length, 2, "recovery never retries the send by itself");
			await submit();
			assert.deepEqual(posts[2], { type: "text", text: `${draft}\n\nSecond draft`, images: [...first.images!, ...first.images!] });
			messages.push(newUserMessage(`${draft}\n\nSecond draft`, [...first.images!, ...first.images!]));
		}
		await paste(photo("newer.gif"), "New draft");
		await act(async () => settle(Response.json({ ok: true })));
		assert.deepEqual(thumbLabels(host), ["newer.gif"]);
		assert.equal(field().textContent, "New draft");
		if (busy) {
			await act(async () => { streamWriter.enqueue(new TextEncoder().encode('data: {"type":"agent_start"}\n\n')); });
			const queueDraft = async () => act(async () => form().dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
			await queueDraft();
			await paste(photo("next.gif"), "Next question");
			await queueDraft();
			assert.equal(posts.length, 2, "both follow-ups wait for completion");
			const finish = async () => act(async () => { streamWriter.enqueue(new TextEncoder().encode("data: [DONE]\n\n")); });
			await finish();
			assert.equal(posts.length, 3);
			assert.deepEqual(posts[2], { type: "text", text: "New draft", images: first.images });
			await act(async () => settle(Response.json({ ok: true })));
			assert.equal(posts.length, 3, "acceptance alone must not release the second message");
			await finish();
			assert.deepEqual(posts[3], { type: "text", text: "Next question", images: first.images });
			await act(async () => settle(new Response("Rejected", { status: 400 })));
			assert.match(host.querySelector('[data-testid="follow-ups"]')!.textContent!, /Warteschlange pausiert.*Next question/);
			assert.equal(posts.length, 4);
		}
	} finally {
		await mounted?.close();
		try { streamWriter.close(); } catch { /* stream already cancelled */ }
		for (const [key, descriptor] of descriptors) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
	}
});
