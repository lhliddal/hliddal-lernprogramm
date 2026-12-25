import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Home } from "../components/home.tsx";
import { NewSession } from "../components/new-session.tsx";
import { Chat } from "../components/chat.tsx";
import { clearOpeningPrompt } from "../components/opening-prompt.ts";
import { HYBRID_DEFAULTS } from "../components/hybrid-controls.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

// Ordinary one-pixel image. Real PathInput events and Chat submission, with
// synthetic storage, router, model catalog and wire acceptance.
const data = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const image = { type: "image", mimeType: "image/gif", data };
class Reader {
	result: string | null = null;
	onloadend?: () => void;
	readAsDataURL(file: File) { this.result = `data:${file.type};base64,${data}`; queueMicrotask(() => this.onloadend?.()); }
	abort() { this.result = null; this.onloadend?.(); }
}

for (const surface of ["Home", "New teaching", "New practice", "New practice with subject", "Home empty", "New empty", "Home empty with subject", "New empty with subject"] as const) test(`${surface}: opening uses the selected submission path`, async () => {
	const home = surface.startsWith("Home");
	const empty = surface.includes("empty");
	const subject = surface.endsWith("subject") ? "fixture-subject" : undefined;
	const configured = !empty || !!subject && home;
	let destinationHybrid = { ...HYBRID_DEFAULTS, ...(subject ? { subject } : {}) };
	const kind = surface.startsWith("New practice") ? "practice" : undefined;
	const text = kind ? "" : "Read my diagram";
	const sourcePath = home ? "/" : "/chat/new";
	const chatId = "opening_fixture";
	const target = `/chat/${chatId}`;
	const writes: unknown[] = [];
	const openings: unknown[] = [];
	let refuseStorage = home && !empty;
	let reply!: (response: Response) => void;
	let create!: (response: Response) => void;
	const session = new Map<string, string>();
	const local = new Map<string, string>();
	const store = (data: Map<string, string>, canWrite = () => true) => ({
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => { if (!canWrite()) throw new Error("fixture quota refusal"); data.set(key, value); },
		removeItem: (key: string) => data.delete(key),
	});
	const overrides = { React, FileReader: Reader, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, sessionStorage: store(session, () => !refuseStorage) };
	const saved = Object.keys(overrides).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
	for (const [key, value] of Object.entries(overrides)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	const model = { provider: "fixture", id: "model", name: "Fixture", input: ["text", "image"], reasoning: false, supportedLevels: ["off"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
	let fixture: Awaited<ReturnType<typeof mountPluginChrome>> | undefined;
	try {
		fixture = await mountPluginChrome({ activate() {} }, home ? <Home initialConfigured={configured} /> : <NewSession initialConfigured={configured} mode={kind ?? "teach"} />, {
			pathname: sourcePath,
			prepareDom(dom) {
				if (subject && empty) Object.defineProperty(dom.window, "lh", { configurable: true, value: { getPathForFile: () => "/tmp/Mechanik.pdf" } });
				Object.defineProperty(dom.window, "location", { configurable: true, value: new URL(`http://fixture${sourcePath}`) });
				Object.defineProperty(dom.window, "localStorage", { configurable: true, value: store(local) });
				Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
				Object.defineProperty(dom.window.HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.clientWidth; } });
			},
			fetch: async (input, init) => {
				const url = String(input);
				if (!configured && url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
				if (url === "/api/models") return Response.json({ providers: [{ id: "fixture", keyPresent: true }], models: [model], slots: Object.fromEntries(["strong", "cheap", "vision"].map(slot => [slot, { model: { provider: model.provider, id: model.id } }])) });
				if (url === "/api/subjects") return Response.json(subject ? [{ id: subject, title: "Mechanik", semester: "", sources: [{ label: "ZSF", available: true }] }] : []);
				if (url === "/api/chats" && init?.method === "POST") {
					writes.push(JSON.parse(String(init.body)));
					return empty ? new Promise<Response>(resolve => { create = resolve; }) : Response.json({ id: chatId });
				}
				if (url === "/api/chat" && init?.method === "POST") {
					openings.push(JSON.parse(String(init.body)));
					return new Promise<Response>(resolve => { reply = resolve; });
				}
				if (url === `/api/chats/${chatId}/hybrid`) {
					destinationHybrid = JSON.parse(String(init?.body));
					return Response.json({ hybrid: destinationHybrid });
				}
				if (url === `/api/chats/${chatId}`) return Response.json({ id: chatId, messages: [], turnInFlight: false, ...(empty ? { hybrid: destinationHybrid } : {}) });
				if (url === `/api/chats/${chatId}/side-chats`) return Response.json({ threads: [] });
				if (url === `/api/jobs?chatId=${chatId}`) return Response.json({ jobs: [], turnInFlight: false });
				if (url === "/api/graph") return Response.json({ nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [], sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [] });
				if (url === "/api/graph/status" || url === "/api/graph/costs") return Response.json({ runs: [] });
				if (url === "/api/settings" || url.startsWith("/api/graph/")) return Response.json({});
				return new Response(null, { status: 404 });
			},
		});
		const field = () => fixture!.document.querySelector('[data-attachment-composer] [data-file-path-input]')!;
		const names = () => Array.from(fixture!.document.querySelectorAll('[data-testid="pending-images"] img')).map(img => img.getAttribute("alt"));
		const paste = async (name: string, mixedText = "") => {
			const file = new File([Buffer.from(data, "base64")], name, { type: image.mimeType });
			const event = new window.Event("paste", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: { files: [file], items: [], getData: (type: string) => type === "text/plain" ? mixedText : "" } });
			await act(async () => field().dispatchEvent(event));
		};
		const submit = () => act(async () => field().closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })));
		const chooseSubject = async (option: number) => {
			const select = fixture!.document.querySelector<HTMLSelectElement>('select[aria-label="Fach"]')!;
			await act(async () => {
				select.options[option]!.selected = true;
				select.dispatchEvent(new window.Event("change", { bubbles: true }));
			});
		};
		const hint = () => fixture!.document.querySelector('[data-testid="session-start-hint"]');
		const progress = () => fixture!.document.querySelector('[data-testid="session-start-progress"]');
		assert.deepEqual(writes, [], "opening the page is passive");
		assert.equal(hint(), null);
		if (subject) {
			await chooseSubject(1);
			assert.equal(hint(), null);
			assert.equal(progress(), null);
			assert.deepEqual(writes, [], "selecting a subject is passive");
		}
		if (empty) {
			await fixture.click(fixture.document.querySelector<HTMLButtonElement>('[aria-label="TWF"]')!);
			assert.deepEqual(writes, [], "changing an option is passive");
			if (home) {
				await act(async () => { field().dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })); });
			} else await submit();
			assert.ok(progress());
			assert.equal(hint(), null);
			await submit();
			assert.deepEqual(writes, [{ title: "", prepare: true, ...(!home || subject ? { hybrid: destinationHybrid } : {}) }]);
			assert.deepEqual(openings, [], "preparation stays on the create request");
			if (subject) {
				assert.equal(field().closest("form")!.hasAttribute("inert"), false);
				await paste("task.gif", "Aufgabe");
				assert.ok(field().closest("form")!.querySelector("button[type=submit]:disabled"));
				await fixture.click(fixture.document.querySelector<HTMLButtonElement>('[data-testid="attach-files"]')!);
			}
			await act(async () => create(Response.json({ id: chatId, preparation: "Modellverbindung fehlt." })));
			if (subject) {
				const picker = fixture.document.querySelector('[data-testid="attach-files-input"]')!;
				Object.defineProperty(picker, "files", { value: [new File([], "Mechanik.pdf")] });
				await act(async () => { picker.dispatchEvent(new window.Event("change", { bubbles: true })); });
			}
			const destination = <PathnameContext.Provider value={target}><Chat chatId={chatId} title="Neue Sitzung" initialConfigured={configured} initialMessages={[]} initialHybrid={destinationHybrid} /></PathnameContext.Provider>;
			await fixture.render(destination);
			assert.match(fixture.document.body.textContent ?? "", /Modellverbindung fehlt/);
			assert.equal(fixture.document.querySelector('[aria-label="TWF"]')?.getAttribute("aria-pressed"), "true");
			assert.deepEqual(openings, [], "a prepared chat waits for the learner's actual question");
			assert.equal(fixture.document.querySelector('[data-testid="user-message"]'), null);
			if (subject) {
				assert.deepEqual(names(), ["task.gif"]);
				assert.match(field().textContent ?? "", /Mechanik.pdf/);
				assert.match(field().textContent ?? "", /Aufgabe/);
				await chooseSubject(0);
				assert.doesNotMatch(fixture.document.body.textContent ?? "", /Modellverbindung fehlt/);
				assert.deepEqual(openings, []);
			}
			return;
		}
		await paste("opening.gif", text);
		assert.equal(hint(), null, "an image-only opening is a learner message");
		assert.deepEqual(names(), ["opening.gif"]);
		assert.equal(field().textContent, text);
		assert.equal(field().closest("form")!.querySelector("button[type=submit]")!.hasAttribute("disabled"), false);
		await submit();
		if (home) {
			assert.match(fixture.document.querySelector('[role="alert"]')?.textContent ?? "", /Deine Nachricht bleibt erhalten/);
			assert.deepEqual(names(), ["opening.gif"]);
			assert.equal(field().textContent, text);
			refuseStorage = false;
			await submit();
		}
		assert.deepEqual(writes, [{ title: text, ...(kind ? { kind } : {}),
			...(home ? {} : { hybrid: { ...destinationHybrid, selection: kind ? "practice" : "auto" } }),
		}], "retry uses the existing creation; bytes do not enter /api/chats");
		assert.deepEqual([...session.values()].map(entry => JSON.parse(entry)), [{ text, attempted: true, imageCount: 1 }], "storage records the missing-image warning even for an image-only draft, never the bytes");
		const destination = <PathnameContext.Provider value={target}><Chat chatId={chatId} title="Fixture" kind={kind} initialConfigured initialMessages={[]} /></PathnameContext.Provider>;
		await fixture.render(destination);
		assert.deepEqual(openings, [{ chatId, input: { type: "text", text, images: [image] } }]);
		assert.ok(fixture.document.querySelector('[data-testid="user-message"] [data-testid="submitted-images"] img'));
		assert.deepEqual(names(), [], "the opening attachments move to the transcript before acceptance");
		assert.equal(field().textContent, "");
		assert.deepEqual([...session.values()].map(entry => JSON.parse(entry)), [{ text, attempted: true, imageCount: 1 }], "the in-flight opening is still recoverable");
		await paste("newer.gif");
		assert.deepEqual(names(), ["newer.gif"], "the opening in flight does not turn paste off");
		if (surface === "New teaching") {
			await act(async () => reply(Response.json({ ok: true })));
			assert.deepEqual(names(), ["newer.gif"], "acceptance clears only the captured opening attachments");
			assert.equal(field().textContent, "");
			return;
		}
		await act(async () => reply(new Response("The selected model does not support images. Your input has been kept.", { status: 400 })));
		assert.match(fixture.document.body.textContent ?? "", /selected model does not support images/);
		assert.deepEqual(names(), ["opening.gif", "newer.gif"]);
		assert.equal(field().textContent, text);
		if (home) {
			await fixture.render(null);
			await fixture.render(destination);
			assert.equal(openings.length, 1, "an attempted opening must not auto-replay on remount");
			assert.deepEqual(names(), ["opening.gif", "newer.gif"]);
			assert.equal(field().textContent, text);
		}
		await submit();
		assert.deepEqual(openings[1], { chatId, input: { type: "text", text, images: [image, image] } });
		await act(async () => reply(Response.json({ ok: true })));
		assert.deepEqual(names(), []);
	} finally {
		await fixture?.close();
		clearOpeningPrompt(chatId);
		for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
	}
});
