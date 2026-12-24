"use client";

import { Check, Pin } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Hint } from "./ui/hint";

export type TwfMode = "off" | "once" | "pinned";

function saveMode(path: string, mode: TwfMode) {
	try {
		if (mode !== "off") sessionStorage.setItem("twf:" + path, mode === "pinned" ? "1" : mode);
		else sessionStorage.removeItem("twf:" + path);
	} catch { /* The in-memory selection still works without storage. */ }
}

export function useTwf(chatId?: string, draft?: { mode: TwfMode; select(mode: TwfMode): void }) {
	const path = chatId ? "/chat/" + encodeURIComponent(chatId) : undefined;
	const [chatMode, setMode] = useState<TwfMode>("off");
	const currentMode = useRef(chatMode);
	const mode = draft?.mode ?? chatMode;
	function change(next: TwfMode) {
		currentMode.current = next;
		if (draft) draft.select(next);
		else setMode(next);
		if (path) saveMode(path, next);
	}
	useLayoutEffect(() => {
		if (!path) return;
		try {
			const saved = sessionStorage.getItem("twf:" + path);
			currentMode.current = saved === "1" ? "pinned" : saved === "once" ? "once" : "off";
		}
		catch { currentMode.current = "off"; }
		setMode(currentMode.current);
	}, [path]);
	return {
		mode,
		select: change,
		message(text: string) {
			if (mode === "off" || /\btwf\b/i.test(text)) return text;
			return text ? "TWF\n" + text : "TWF";
		},
		restoreOnce() {
			if (mode === "once" && currentMode.current === "off") change("once");
		},
		accepted() {
			if (mode === "once" && currentMode.current === "once") change("off");
		},
		startChat(target: string, emptyStart = false) {
			if (mode === "pinned" || (emptyStart && mode === "once")) saveMode(target, mode);
		},
	};
}

export type Twf = ReturnType<typeof useTwf>;

export function TwfButton({ twf, focusEditor }: { twf: Twf; focusEditor: () => void }) {
	const select = (mode: TwfMode) => {
		twf.select(mode);
		focusEditor();
	};
	const active = twf.mode !== "off";
	const pinned = twf.mode === "pinned";
	const pinLabel = pinned ? "Fixierung lösen und TWF einmalig verwenden" : "TWF für diesen Chat fixieren";
	const label = pinned ? "TWF für diesen Chat deaktivieren" : active ? "TWF für die nächste Nachricht deaktivieren" : "Meinen Lösungsweg prüfen, ohne den nächsten Schritt vorwegzunehmen";
	return <div className={active ? "flex shrink-0 items-center rounded-lg bg-success/15 text-success" : "flex shrink-0 text-muted-foreground"}>
		<Hint label={`Tipp wenn falsch: ${label}`}>
			<button type="button" aria-label="TWF" aria-pressed={active} onClick={() => select(active ? "off" : "once")}
				className="flex h-8 items-center gap-1 rounded-lg px-2 font-sans text-sm font-medium hover:bg-foreground/5 hover:text-foreground">
				{active && <Check size={14}/>}TWF
			</button>
		</Hint>
		{active && <Hint label={pinLabel}>
			<button type="button" aria-label={pinLabel} aria-pressed={pinned} onClick={() => select(pinned ? "once" : "pinned")}
				className="flex size-8 items-center justify-center rounded-lg hover:bg-foreground/10 aria-pressed:bg-success aria-pressed:text-background">
				<Pin size={15} fill={pinned ? "currentColor" : "none"}/>
			</button>
		</Hint>}
	</div>;
}
