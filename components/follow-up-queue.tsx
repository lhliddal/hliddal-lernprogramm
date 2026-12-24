"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ListOrderedIcon, PencilIcon, SendHorizontalIcon, XIcon } from "lucide-react";
import type { ChatInput } from "@/src/core";

type Input = Extract<ChatInput, { type: "text" }>;
type Entry = { id: number; input: Input };
type Delivery = (input: Input, accepted: () => void) => Promise<boolean>;

// Keep prepared attachments in this tab across chat navigation. Only a mounted
// chat can send. Acknowledgements may arrive after its view has detached.
const queues = new Map<string, FollowUpQueue>();

export class FollowUpQueue {
	private nextId = 0;
	private listeners = new Set<() => void>();
	private state: { entries: Entry[]; paused: boolean; sending?: number } = { entries: [], paused: false };
	constructor(private chatId: string) {}
	static forChat(id: string) { return queues.get(id) ?? new FollowUpQueue(id); }
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	};
	snapshot = () => this.state;
	private update(change: Partial<typeof this.state>) {
		this.state = { ...this.state, ...change };
		if (this.state.entries.length) queues.set(this.chatId, this);
		else {
			this.state.paused = false;
			queues.delete(this.chatId);
		}
		for (const listener of this.listeners) listener();
	}
	add(input: Input) {
		this.update({ entries: [...this.state.entries, { id: ++this.nextId, input }] });
	}
	pause = () => {
		if (this.state.entries.length && !this.state.paused) this.update({ paused: true });
	};
	resume = () => this.update({ paused: false });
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
		this.update({ sending: entry.id });
		try {
			await post(entry.input, () => {
				this.update({ entries: this.state.entries.filter(e => e !== entry), sending: undefined });
			});
		} finally {
			// A refused POST still belongs to the queue. Never replay it in a loop.
			if (this.state.sending === entry.id) this.update({ sending: undefined, paused: true });
		}
	}
}

export function FollowUps({ queue, busy, blocked, failed, send, steer }: {
	queue: FollowUpQueue; busy: boolean; blocked: boolean; failed: boolean; send: Delivery; steer: Delivery;
}) {
	const { entries, sending, paused } = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
	const [editing, setEditing] = useState<number>();
	const first = entries[0];
	useEffect(() => {
		if (!first) return;
		if (failed) return queue.pause();
		if (!busy && !blocked && !paused && sending === undefined && editing === undefined) void queue.deliver(first, send);
	}, [first, busy, blocked, failed, paused, sending, editing, queue, send]);
	if (!first) return null;
	const locked = sending !== undefined || editing !== undefined;
	return <div className="mb-2 rounded-xl border border-primary/30 bg-card text-sm text-foreground shadow-sm" data-testid="follow-ups">
		<div className="flex items-center justify-between gap-2 rounded-t-xl bg-primary/10 px-3 py-2">
			<span role="status" aria-atomic="true" className="flex items-center gap-2 font-medium">
				<ListOrderedIcon className="size-4 shrink-0" aria-hidden="true" />
				{paused ? "Warteschlange pausiert" : sending !== undefined ? "Wird gesendet…" : busy ? "Eingereiht · Versand nach der Antwort" : "Warteschlange"} · {entries.length}
			</span>
			{paused && <button type="button" title={failed ? "Fehlgeschlagene Nachricht erneut senden" : "Eingereihte Nachrichten weiter abarbeiten"} disabled={locked || blocked || (failed && busy)} className="underline disabled:opacity-50" onClick={() => {
				queue.resume();
				if (failed) void queue.deliver(first, send);
			}}>Fortsetzen</button>}
		</div>
		<div className="max-h-36 overflow-y-auto px-3">
			{entries.map((entry, index) => {
				const { text, images } = entry.input;
				const action = busy ? "Jetzt eingreifen" : "Jetzt senden";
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
						<textarea autoFocus aria-label="Eingereihte Nachricht" defaultValue={text} className="min-w-0 flex-1 rounded border p-1" onKeyDown={event => {
							if (event.nativeEvent.isComposing) return;
							if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setEditing(undefined); }
							if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
						}} />
						<button type="submit" title="Änderungen speichern"><CheckIcon /></button>
						<button type="button" title="Bearbeiten abbrechen" onClick={() => setEditing(undefined)}><XIcon /></button>
					</form> : <>
						<span className="min-w-0 flex-1 truncate" title={text}>{text}</span>
						{entries.length > 1 && <>
							<button type="button" title="Nachricht in der Warteschlange vorziehen" disabled={locked || !index} onClick={() => queue.move(entry, -1)}><ArrowUpIcon /></button>
							<button type="button" title="Nachricht in der Warteschlange nach hinten verschieben" disabled={locked || index === entries.length - 1} onClick={() => queue.move(entry, 1)}><ArrowDownIcon /></button>
						</>}
						<button type="button" title="Nachricht bearbeiten" disabled={locked} onClick={() => setEditing(entry.id)}><PencilIcon /></button>
						<button type="button" title={action} disabled={locked || blocked} onClick={() => void queue.deliver(entry, busy ? steer : send)}><SendHorizontalIcon /></button>
						<button type="button" className="danger-action" title="Nachricht entfernen" disabled={locked} onClick={() => queue.remove(entry)}><XIcon /></button>
					</>}
				</div>;
			})}
		</div>
	</div>;
}
