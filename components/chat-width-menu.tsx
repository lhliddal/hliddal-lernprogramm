"use client";

import { MoveHorizontalIcon } from "lucide-react";
import { useAppearance } from "./settings/appearance";
import { transcriptWidthLabel } from "./settings/appearance-section";
import { ThinSelect } from "./settings/controls";
import { useSettingsWriter } from "./settings/settings-dialog";

/** Fixed maximums in rem: a narrower window simply fills up. Null = no cap. */
const CHAT_WIDTHS = [
	{ label: "Schmal", rem: 46 },
	{ label: "Mittel", rem: 60 },
	{ label: "Breit", rem: 76 },
	{ label: "Volle Breite", rem: null },
] as const;

/** Quick steps for the chat width setting. A value chosen with the exact
 *  slider in the settings stays visible as its own entry. */
export function chatWidthOptions(current: number | null) {
	const steps = CHAT_WIDTHS.map(({ label, rem }) => ({ value: String(rem), label }));
	return CHAT_WIDTHS.some(({ rem }) => rem === current)
		? steps
		: [...steps, { value: String(current), label: `Eigene (${transcriptWidthLabel(current)})` }];
}

export function ChatWidthMenu() {
	const { appearance, delta } = useAppearance();
	const { write, error } = useSettingsWriter();
	const current = appearance.transcriptMaxWidth;
	return <div className="lh-no-drag flex shrink-0 items-center gap-1">
		{error && <span role="alert" className="text-xs text-destructive">Breite nicht gespeichert</span>}
		<ThinSelect ariaLabel="Chatbreite" testid="chat-width" icon={<MoveHorizontalIcon aria-hidden className="size-4" />}
			value={String(current)} options={chatWidthOptions(current)}
			// Full width is the absence of a cap, as in the settings.
			onChange={next => { void write("appearance", { ...delta, transcriptMaxWidth: next === "null" ? undefined : Number(next) }); }} />
	</div>;
}
