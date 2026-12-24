"use client";

import { useEffect, useState } from "react";
import { BrailleSpinner } from "./braille-spinner";

export type SessionStartPhase = "opening" | "local" | "subject";

export function SessionStartStatus({ phase }: { phase?: SessionStartPhase }) {
	if (!phase || phase === "opening") return null;
	return <div data-testid="session-start-progress" className="flex justify-center text-muted-foreground">
		<BrailleSpinner label="Sitzung wird vorbereitet" />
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
