"use client";

import { useEffect, useState } from "react";
import { BrailleSpinner } from "./braille-spinner";

export type SessionStartPhase = "opening" | "local" | "subject";

export function SessionStartStatus({ phase }: { phase?: SessionStartPhase }) {
	if (!phase || phase === "opening") return null;
	const label = phase === "subject" ? "Fach wird vorbereitet" : "Chat wird vorbereitet";
	return <div data-testid="session-start-progress" className="mb-2 flex items-center justify-center gap-2 text-xs text-muted-foreground">
		<BrailleSpinner label={label} /><span aria-hidden="true">{label} …</span>
	</div>;
}

// Only a fresh, explicit preparation has a status. Reopening an older chat
// must not present a previous check as today's file availability.
let last: { chatId: string; subject?: string; text: string } | undefined;

export function savePreparation(chatId: string, subject: string | undefined, text: string) {
	last = { chatId, subject, text };
}

export function PreparationStatus({ chatId, subject }: { chatId: string; subject?: string }) {
	const [snapshot, setSnapshot] = useState<typeof last>();
	useEffect(() => { setSnapshot(last); }, [chatId]);
	if (!snapshot || snapshot.chatId !== chatId || (snapshot.subject || "") !== (subject || "")) return null;
	return <p role="status" className="text-center text-xs text-muted-foreground">{snapshot.text}</p>;
}
