"use client";

import { createContext, useState, useSyncExternalStore } from "react";

/** One write at a time per composer. An Enter during a write waits for
 * confirmation, including shortcut-driven model changes. Never replay a
 * refused send when the learner eventually corrects the setting. */
export class ComposerWrites {
	private pending?: Promise<boolean>;
	private message = "";
	private listeners = new Set<() => void>();
	subscribe = (notify: () => void) => {
		this.listeners.add(notify);
		return () => { this.listeners.delete(notify); };
	};
	snapshot = () => this.message;
	private update(message: string) {
		this.message = message;
		for (const notify of this.listeners) notify();
	}
	get saving() { return !!this.pending; }
	get blocked() { return !!this.message; }
	ready = () => this.pending ?? Promise.resolve(!this.blocked);
	save(write: () => Promise<void>, label: string) {
		if (this.pending) return this.pending;
		this.pending = Promise.resolve().then(write).then(() => {
			this.pending = undefined;
			this.update("");
			return true;
		}, () => {
			this.pending = undefined;
			this.update(label + " konnte nicht gespeichert werden. Deine Eingabe bleibt erhalten.");
			return false;
		});
		this.update(label + " wird gespeichert …");
		return this.pending;
	}
	Status = () => {
		const message = useSyncExternalStore(this.subscribe, this.snapshot, this.snapshot);
		if (!message) return null;
		return <div className="px-3 py-1 text-xs" role={this.saving ? "status" : "alert"}>
			{message}
			{!this.saving && <button className="ml-2 underline" type="button" onClick={() => this.update("")}>Bisherige Einstellung verwenden</button>}
		</div>;
	};
}

export const ComposerSettings = createContext<ComposerWrites | null>(null);
const noSubscription = () => () => {};
const noStatus = () => "";
export function useSettingStatus(settings: ComposerWrites | null) {
	return useSyncExternalStore(settings?.subscribe ?? noSubscription, settings?.snapshot ?? noStatus, noStatus);
}
export function useComposerSettings() {
	const [writes] = useState(() => new ComposerWrites());
	return writes;
}
