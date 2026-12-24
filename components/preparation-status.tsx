"use client";

import { useEffect, useState } from "react";
import { BrailleSpinner } from "./braille-spinner";

export type SessionStartPhase = "opening" | "local" | "subject";

export function SessionStartStatus({ phase, empty, subject }: { phase?: SessionStartPhase; empty: boolean; subject?: string }) {
	if (phase === "local" || phase === "subject") {
		const message = phase === "subject" ? "ILM und Fachquellen werden für die Sitzung vorbereitet …" : "Die Sitzung wird lokal vorbereitet …";
		return <div data-testid="session-start-progress" className="mb-1 flex items-center gap-2 px-2 py-1 text-sm text-foreground">
			<BrailleSpinner label={message} /><span aria-hidden="true">{message}</span>
		</div>;
	}
	if (phase || !empty || !subject) return null;
	return <p data-testid="session-start-hint" className="mb-1 px-2 text-xs text-muted-foreground">
		Beim leeren Start mit verfügbarem Modell liest die KI deine ILM-Regeln und sichtet Struktur, Kapitel und Notation deiner Zusammenfassung. Das kann Tokens kosten.
	</p>;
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
	return <p role="status" className="text-center text-sm text-muted-foreground">{snapshot.text}</p>;
}
