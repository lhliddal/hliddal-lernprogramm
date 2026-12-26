"use client";

import { randomHex, SIDE_QUESTION_MAX_CHARS, type ChatInput } from "@/src/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ListOrderedIcon, PencilIcon, SendHorizontalIcon, XIcon } from "lucide-react";
import { chatDrafts, type ChatDrafts } from "./chat-drafts";
import type { SidePassage } from "./use-side-thread";

export type FollowUpInput = Extract<ChatInput, { type: "text" }> & {
	side?: { requestId: string; passage?: SidePassage; working?: string };
};
type Entry = { id: number; input: FollowUpInput };
type Delivery = (input: FollowUpInput, accepted: () => void) => Promise<boolean>;

// One live queue per editor in this document. Only the prepared inputs
// survive restart. Restored work always waits for explicit confirmation.
const queues = new WeakMap<ChatDrafts, Map<string, FollowUpQueue>>();

export class FollowUpQueue {
	private nextId = 0;
	private listeners = new Set<() => void>();
	private state: { entries: Entry[]; paused: boolean; reason?: string; sending?: number } = { entries: [], paused: false };
	private loaded = false;
	constructor(private drafts: ChatDrafts, private key = "queue") {}
	static forChat(id: string, threadId?: string) {
		const drafts = chatDrafts(id);
		const byEditor = queues.get(drafts) ?? new Map<string, FollowUpQueue>();
		queues.set(drafts, byEditor);
		const key = threadId ? `queue:${threadId}` : "queue";
		const queue = byEditor.get(key) ?? new FollowUpQueue(drafts, key);
		byEditor.set(key, queue);
		return queue;
	}
	private load = () => {
		if (this.loaded) return;
		if (!this.drafts.ready) { void this.drafts.load().then(this.load); return; }
		if (this.drafts.unread) return; // Saving now could replace an unread queue.
		this.loaded = true;
		const inputs = this.drafts.field(this.key).data<{ inputs: FollowUpInput[] }>()?.inputs;
		const pending = this.state.entries;
		if (inputs?.length && Array.isArray(inputs)) {
			const restored = inputs.map(input => ({ id: ++this.nextId, input }));
			this.state = { ...this.state, entries: [...restored, ...pending], paused: true, reason: "Wiederhergestellt. Prüfe vor dem Fortsetzen, was bereits im Chat steht." };
			for (const listener of this.listeners) listener();
		}
		if (pending.length) this.save();
	};
	private save(claim?: string) {
		const inputs = this.state.entries.map(entry => entry.input);
		this.drafts.field(this.key).setData(inputs.length ? { inputs, claim } : undefined);
	}
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		// Subscribing retries a failed read; a later recovery loads the queue too.
		const stop = this.drafts.subscribe(this.load);
		this.load();
		return () => { this.listeners.delete(listener); stop(); };
	};
	snapshot = () => this.state;
	private update(change: Partial<typeof this.state>) {
		this.state = { ...this.state, ...change };
		if (!this.state.entries.length) { this.state.paused = false; this.state.reason = undefined; }
		if (change.entries && this.loaded) this.save();
		for (const listener of this.listeners) listener();
	}
	add(input: FollowUpInput) {
		this.load();
		if (this.drafts.unread) void this.drafts.load().then(this.load);
		this.update({ entries: [...this.state.entries, { id: ++this.nextId, input }] });
	}
	pause = (reason = "Antwort gestoppt.") => {
		if (this.state.entries.length && !this.state.paused) this.update({ paused: true, reason });
	};
	resume = () => this.update({ paused: false, reason: undefined });
	remove(entry: Entry) {
		if (this.state.sending !== entry.id) this.update({ entries: this.state.entries.filter(e => e !== entry) });
	}
	edit(entry: Entry, text: string) {
		if (this.state.sending === entry.id || (!text.trim() && !entry.input.images?.length)) return;
		this.update({ entries: this.state.entries.map(e => e === entry ? { ...e, input: { ...e.input, text: text.trim() } } : e) });
	}
	move(entry: Entry, offset: number) {
		const entries = [...this.state.entries];
		const index = entries.indexOf(entry);
		if (index < 0 || !entries[index + offset] || this.state.sending !== undefined) return;
		entries.splice(index, 1);
		entries.splice(index + offset, 0, entry);
		this.update({ entries });
	}
	async deliver(entry: Entry, post: Delivery) {
		if (this.state.sending !== undefined || !this.state.entries.includes(entry)) return;
		const wasPaused = this.state.paused;
		const mounted = this.listeners.size > 0;
		this.update({ sending: entry.id });
		// Only a started POST can have an unknown outcome.
		let posted = false;
		let unsent = "Klicke auf «Fortsetzen», um es erneut zu versuchen.";
		try {
			// Compare-and-swap before posting. Two windows restoring the same
			// queue cannot both deliver an entry, even if one has a stale view.
			if (!this.loaded) {
				await this.drafts.load();
				this.load();
				// Never send in the delivery that first reads the stored queue.
				unsent = this.loaded ? "Die Entwürfe sind jetzt geladen. Prüfe die Warteschlange vor dem Fortsetzen." : `${this.drafts.error} ${unsent}`;
				return;
			}
			this.save(randomHex(16));
			if (!await this.drafts.flush()) { unsent = `${this.drafts.error} ${unsent}`; return; }
			if ((mounted && !this.listeners.size) || (!wasPaused && this.state.paused)) return;
			posted = true;
			await post(entry.input, () => {
				this.update({ entries: this.state.entries.filter(e => e !== entry), sending: undefined });
			});
		} finally {
			// A refused POST still belongs to the queue. Never replay it in a loop.
			if (this.state.sending === entry.id) this.update({ sending: undefined, paused: true, reason: posted
				? "Versand nicht bestätigt. Prüfe den Chat vor dem Fortsetzen."
				: `Nicht gesendet. ${unsent}` });
		}
	}
}

export function FollowUps({ queue, busy, blocked, failed, send, steer, compact, waitReason }: {
	queue: FollowUpQueue; busy: boolean; blocked: boolean; failed: boolean; send: Delivery; steer?: Delivery; compact?: boolean; waitReason?: string;
}) {
	const { entries, sending, paused, reason } = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
	const [editing, setEditing] = useState<number>();
	const first = entries[0];
	useEffect(() => {
		if (!first) return;
		if (failed && sending === undefined) return queue.pause("Die letzte Antwort wurde unterbrochen.");
		if (!busy && !blocked && !paused && sending === undefined && editing === undefined) void queue.deliver(first, send);
	}, [first, busy, blocked, failed, paused, sending, editing, queue, send]);
	if (!first) return null;
	const locked = sending !== undefined || editing !== undefined;
	const status = sending !== undefined ? "Wird gesendet …"
		: paused ? "Warteschlange pausiert"
		: editing !== undefined ? "Wartet auf deine Änderung"
		: blocked ? waitReason ?? "Verbindung wird hergestellt …"
		: busy ? "Eingereiht · Versand nach der Antwort" : "Warteschlange";
	return <div className={`mb-2 min-w-0 rounded-xl border border-primary/30 bg-card text-foreground shadow-sm ${compact ? "text-xs" : "text-sm"}`} data-testid="follow-ups">
		<div className="flex items-center justify-between gap-2 rounded-t-xl bg-primary/10 px-3 py-2">
			<span role="status" aria-atomic="true" className="flex items-center gap-2 font-medium">
				<ListOrderedIcon className="size-4 shrink-0" aria-hidden="true" />
				{status} · {entries.length}
			</span>
			{paused && <button type="button" title="Eingereihte Nachrichten weiter abarbeiten" disabled={locked || blocked || (failed && busy)} className="underline disabled:opacity-50" onClick={() => {
				queue.resume();
				if (failed) void queue.deliver(first, send);
			}}>Fortsetzen</button>}
		</div>
		{paused && (waitReason || reason) && <p className="px-3 pt-1 text-xs text-muted-foreground">{waitReason || reason}</p>}
		<div className={compact ? "max-h-28 overflow-y-auto px-1" : "max-h-36 overflow-y-auto px-3"}>
			{entries.map((entry, index) => {
				const { text, images } = entry.input;
				const action = busy ? "Jetzt eingreifen" : "Jetzt senden";
				const deliver = busy ? steer : send;
				const passage = entry.input.side?.passage?.text;
				return <div key={entry.id} className="flex items-center gap-1 border-t py-1 text-foreground [&_button]:rounded-md [&_button]:p-1.5 [&_button:hover]:bg-accent [&_button:disabled]:opacity-30 [&_svg]:size-3.5">
					<span className="w-5 shrink-0 text-xs tabular-nums text-muted-foreground">{index + 1}.</span>
					{images?.length ? <span className="shrink-0">{images.length} {images.length === 1 ? "Bild" : "Bilder"}</span> : null}
					{editing === entry.id ? <form className="flex min-w-0 flex-1 items-center" onSubmit={event => {
						event.preventDefault();
						const value = event.currentTarget.querySelector("textarea")!.value;
						if (!value.trim() && !images?.length) return;
						queue.edit(entry, value);
						setEditing(undefined);
					}}>
						<textarea autoFocus maxLength={compact ? SIDE_QUESTION_MAX_CHARS : undefined} aria-label="Eingereihte Nachricht" defaultValue={text} className="min-w-0 flex-1 rounded border p-1" onKeyDown={event => {
							if (event.nativeEvent.isComposing) return;
							if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setEditing(undefined); }
							if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
						}} />
						<button type="submit" title="Änderungen speichern"><CheckIcon /></button>
						<button type="button" title="Bearbeiten abbrechen" onClick={() => setEditing(undefined)}><XIcon /></button>
					</form> : <>
						<span className="min-w-0 flex-1 truncate" title={text}>
							{passage && <span className="block truncate text-xs text-muted-foreground" title={passage}>«{passage}»</span>}
							{text}
						</span>
						{entries.length > 1 && <>
							<button type="button" title="Nachricht in der Warteschlange vorziehen" disabled={locked || !index} onClick={() => queue.move(entry, -1)}><ArrowUpIcon /></button>
							<button type="button" title="Nachricht in der Warteschlange nach hinten verschieben" disabled={locked || index === entries.length - 1} onClick={() => queue.move(entry, 1)}><ArrowDownIcon /></button>
						</>}
						<button type="button" title="Nachricht bearbeiten" disabled={locked} onClick={() => setEditing(entry.id)}><PencilIcon /></button>
						{deliver && <button type="button" title={action} aria-label={busy ? "Steer · Jetzt eingreifen" : action}
							className="flex items-center gap-1 text-xs font-medium text-primary" disabled={locked || blocked}
							onClick={() => void queue.deliver(entry, deliver)}>
							<SendHorizontalIcon className={busy ? undefined : "translate-x-[0.5px]"} />{busy && "Steer"}
						</button>}
						<button type="button" className="danger-action" title="Nachricht entfernen" disabled={locked} onClick={() => queue.remove(entry)}><XIcon /></button>
					</>}
				</div>;
			})}
		</div>
	</div>;
}
