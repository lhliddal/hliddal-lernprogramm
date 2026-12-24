"use client";

import { Check, Pin } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { Hint } from "./ui/hint";

type Mode = "off" | "once" | "pinned";

function savePin(path: string, pinned: boolean) {
	try {
		if (pinned) sessionStorage.setItem("twf:" + path, "1");
		else sessionStorage.removeItem("twf:" + path);
	} catch { /* The in-memory selection still works without storage. */ }
}

export function useTwf(chatId?: string) {
	const path = chatId ? "/chat/" + encodeURIComponent(chatId) : undefined;
	const [mode, setMode] = useState<Mode>("off");
	useLayoutEffect(() => {
		if (!path) return;
		try { setMode(sessionStorage.getItem("twf:" + path) ? "pinned" : "off"); }
		catch { setMode("off"); }
	}, [path]);
	return {
		mode,
		select(next: Mode) {
			setMode(next);
			if (path) savePin(path, next === "pinned");
		},
		message(text: string) {
			if (mode === "off" || /\btwf\b/i.test(text)) return text;
			return text ? "TWF\n" + text : "TWF";
		},
		restoreOnce() {
			if (mode === "once") setMode(current => current === "off" ? "once" : current);
		},
		accepted() {
			if (mode === "once") setMode(current => current === "once" ? "off" : current);
		},
		startChat(target: string) {
			if (mode === "pinned") savePin(target, true);
		},
	};
}

export type Twf = ReturnType<typeof useTwf>;

export function TwfButton({ twf, focusEditor }: { twf: Twf; focusEditor: () => void }) {
	const select = (mode: Mode) => {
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
