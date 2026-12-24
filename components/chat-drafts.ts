"use client";

import { useMemo, useSyncExternalStore } from "react";
import { isSubmissionImageMimeType, randomHex } from "@/src/core";
import type { DraftPatch, DraftSnapshot, SavedDraft } from "@/lib/chat-draft-format";
import { ClipboardImageDraft } from "./clipboard-images";
import { encodeClipboardImages, restoreSubmittedText } from "./plugin-submission-adapters";

const readError = "Gespeicherte Entwürfe konnten nicht geladen werden. Deine Änderungen bleiben in diesem Fenster.";
const writeError = "Entwürfe konnten nicht gespeichert werden. Lass dieses Fenster geöffnet und prüfe deine Eingaben.";
const conflict = "Dieser Entwurf wurde in einem anderen Fenster geändert. Sichere deine Eingabe, bevor du neu lädst.";

// Persist the actual bytes, never preview URLs or local filesystem paths.
// A stable reference lets keystrokes, queue moves and ACKs write just the
// small index. Only newly attached or newly prepared images need uploading.
const tokens = new WeakMap<object, string>();
function tokenFor(image: object) {
	const token = tokens.get(image) ?? randomHex(16);
	tokens.set(image, token);
	return token;
}

export class ChatDraft {
	text = "";
	private metadata: unknown;
	private pending?: { text: string; hidden: boolean };
	private edited = new Set<string>();
	readonly images = new ClipboardImageDraft(() => this.touch("images"));

	constructor(readonly key: string, private changed: (field: ChatDraft, immediate: boolean) => void) {}

	private touch(channel: string, immediate = true) {
		this.edited.add(channel);
		this.changed(this, immediate);
	}
	save(text: string) {
		if (!text && this.pending) this.pending.hidden = true;
		this.text = text;
		this.touch("text", !text);
	}
	data<T>(): T | undefined { return this.metadata as T | undefined; }
	setData(value: unknown) {
		this.metadata = value;
		this.touch("data");
	}
	clear() {
		this.text = "";
		this.pending = undefined;
		this.metadata = undefined;
		this.images.remove(new Set(this.images.images.map(image => image.id)));
		this.edited = new Set(["text", "images", "data"]);
		this.changed(this, true);
	}

	/** The editor can empty immediately. Recovery still includes the submitted
	 * text until ACK, even if another draft is typed or queued meanwhile. */
	preview() {
		const preview = this.pending = { text: this.text, hidden: false };
		// Native editors can decline a synchronous clear during IME input.
		queueMicrotask(() => { if (!preview.hidden && this.pending === preview) this.pending = undefined; });
		return (accepted = true) => {
			if (this.pending !== preview || !preview.hidden) return;
			if (!accepted) this.text = restoreSubmittedText(preview.text, this.text);
			this.pending = undefined;
			this.touch("text");
		};
	}

	serialize(media: Map<string, File | string>): SavedDraft | undefined {
		const text = restoreSubmittedText(this.pending?.hidden ? this.pending.text : "", this.text);
		if (!text && this.metadata === undefined && !this.images.images.length) return;
		const refs = new Set<string>();
		const reference = (image: object, bytes: File | string) => {
			const token = tokenFor(image);
			refs.add(token);
			media.set(token, bytes);
			return token;
		};
		const images = this.images.images.map(({ file }) => ({
			name: file.name, type: file.type, token: reference(file, file),
		}));
		const payload = JSON.stringify({ text, images, data: this.metadata }, (_key, value) => {
			if (value instanceof Set) return { $draftSet: [...value] };
			if (value?.type === "image" && isSubmissionImageMimeType(value.mimeType) && typeof value.data === "string") {
				return { ...value, data: undefined, $draftImage: reference(value, value.data) };
			}
			return value;
		});
		return { revision: randomHex(16), payload, media: [...refs] };
	}

	restore(saved: SavedDraft, media: DraftSnapshot["media"]) {
		const bytes = (token: string) => {
			const data = media[token];
			if (!data || !saved.media.includes(token)) throw new Error(readError);
			return data;
		};
		const restored = JSON.parse(saved.payload, (_key, value) => {
			if (Array.isArray(value?.$draftSet)) return new Set(value.$draftSet);
			if (value?.type === "image" && value.$draftImage) {
				const { $draftImage, ...image } = value;
				image.data = bytes($draftImage);
				tokens.set(image, $draftImage);
				return image;
			}
			return value;
		});
		if (typeof restored?.text !== "string" || !Array.isArray(restored.images)) throw new Error(readError);
		// Local changes made while the read was pending win channel by channel.
		if (!this.edited.has("images")) {
			const files = restored.images.map(({ token, name, type }: { token: string; name: string; type: string }) => {
				const binary = atob(bytes(token));
				const buffer = new Uint8Array(binary.length);
				for (let i = 0; i < binary.length; i++) buffer[i] = binary.charCodeAt(i);
				const file = new File([buffer], name, { type });
				tokens.set(file, token);
				return file;
			});
			this.images.add(files, true);
			if (this.images.notice) throw new Error(readError);
		}
		if (!this.edited.has("text")) this.text = restored.text;
		if (!this.edited.has("data")) this.metadata = restored.data;
	}
}

export class ChatDrafts {
	ready = false;
	error?: string;
	private fields = new Map<string, ChatDraft>();
	private saved = new Map<string, SavedDraft>();
	private dirty = new Set<ChatDraft>();
	private listeners = new Set<() => void>();
	private status = 0;
	private revision = 0;
	private lastWrite = 0;
	private timer?: ReturnType<typeof setTimeout>;
	private loading?: Promise<void>;
	private writing?: Promise<boolean>;
	private readonly url: string;

	constructor(id: string, private request: typeof fetch | undefined) {
		this.url = "/api/drafts/" + encodeURIComponent(id);
	}

	field(key: string) {
		let field = this.fields.get(key);
		if (!field) {
			field = new ChatDraft(key, (touched, immediate) => {
				this.dirty.add(touched);
				this.notify(false);
				if (this.writing || !this.request) return;
				// Coalesce rapid typing, but commit pastes, queue changes,
				// explicit clears and acknowledgements in the same task.
				const delay = 120 - (Date.now() - this.lastWrite);
				if (immediate || delay <= 0) void this.flush();
				else this.timer ??= setTimeout(this.flushPending, delay);
			});
			this.fields.set(key, field);
		}
		return field;
	}
	private flushPending = () => { if (this.dirty.size) void this.flush(); };
	subscribe = (listener: () => void) => {
		const owner = typeof window === "undefined" ? undefined : window;
		owner?.addEventListener("pagehide", this.flushPending);
		this.listeners.add(listener);
		void this.load();
		return () => {
			this.listeners.delete(listener);
			if (!this.listeners.size) {
				owner?.removeEventListener("pagehide", this.flushPending);
				this.flushPending();
			}
		};
	};
	getStatus = () => this.status;
	getRevision = () => this.revision;
	private notify(status: boolean) {
		if (status) this.status++;
		this.revision++;
		for (const listener of this.listeners) listener();
	}
	load() { return this.loading ??= this.read(); }
	private async read() {
		try {
			if (!this.request) return;
			const response = await this.request(this.url, { cache: "no-store" });
			if (!response.ok) throw new Error(readError);
			const snapshot: DraftSnapshot = await response.json();
			this.saved = new Map(snapshot.fields);
			for (const [key, record] of this.saved) this.field(key).restore(record, snapshot.media);
		} catch { this.error = readError; }
		finally {
			this.ready = true;
			this.notify(true);
		}
	}

	// Serialize writes per scope. Mutations from the same task (enqueue and
	// clear, or image and text acceptance) form a single atomic patch.
	flush() {
		clearTimeout(this.timer);
		this.timer = undefined;
		return this.writing ??= Promise.resolve().then(async () => {
			try {
				await this.load();
				if (!this.request) return true;
				if (this.error === readError || this.error === conflict) return false;
				while (this.dirty.size) {
					const batch = this.dirty;
					this.dirty = new Set();
					try { await this.write(batch, this.request); }
					catch (error) {
						for (const field of batch) this.dirty.add(field);
						this.error = error instanceof Error && error.message === conflict ? conflict : writeError;
						this.notify(true);
						return false;
					}
				}
				if (this.error) { this.error = undefined; this.notify(true); }
				return true;
			} finally { this.writing = undefined; }
		});
	}
	private async write(batch: Set<ChatDraft>, request: typeof fetch) {
		const media = new Map<string, File | string>();
		const patch: DraftPatch = { changes: [], media: {} };
		for (const field of batch) {
			const previous = this.saved.get(field.key);
			const next = field.serialize(media);
			if (previous?.payload !== next?.payload) patch.changes.push({ key: field.key, expected: previous?.revision, next });
		}
		if (!patch.changes.length) return;
		const stored = new Set([...this.saved.values()].flatMap(field => field.media));
		for (const [token, source] of media) if (!stored.has(token)) {
			patch.media[token] = typeof source === "string" ? source : (await encodeClipboardImages([source], new AbortController().signal))[0]!.data;
		}
		const body = JSON.stringify(patch);
		this.lastWrite = Date.now();
		const response = await request(this.url, {
			method: "PUT", headers: { "Content-Type": "application/json" }, body,
			keepalive: new Blob([body]).size < 60 * 1024,
		});
		if (!response.ok) throw new Error(response.status === 409 ? conflict : writeError);
		for (const { key, next } of patch.changes) {
			if (next) this.saved.set(key, next);
			else this.saved.delete(key);
		}
	}
}

// Acknowledgements may arrive after navigation. Share the owner within one
// document, never across server renders or between independently open tabs.
const documents = new WeakMap<Document, Map<string, ChatDrafts>>();
export function chatDrafts(id: string) {
	if (typeof document === "undefined") return new ChatDrafts(id, undefined);
	const scopes = documents.get(document) ?? new Map<string, ChatDrafts>();
	documents.set(document, scopes);
	let drafts = scopes.get(id);
	if (!drafts) {
		drafts = new ChatDrafts(id, document.defaultView?.fetch?.bind(document.defaultView));
		scopes.set(id, drafts);
	}
	return drafts;
}
const serverSnapshot = () => 0;
export function useChatDrafts(id: string, reactive = false) {
	const drafts = useMemo(() => chatDrafts(id), [id]);
	useSyncExternalStore(drafts.subscribe, reactive ? drafts.getRevision : drafts.getStatus, serverSnapshot);
	return drafts;
}
