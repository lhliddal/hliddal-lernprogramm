"use client";

import { memo, useLayoutEffect, useState } from "react";
import { MessageResponse } from "./ai-elements/message";
import { TranscriptChevron, TranscriptSummary } from "./transcript-entry";
import { useAppearance } from "./settings/appearance";

// Keep the disclosure stable as references arrive. On completion, missing
// delimiters or missing explanation always fall back to the full Markdown.
export function splitReferences(text: string, streaming = false) {
	const heading = /^\s*(?:#{1,6}[ \t]+)?(?:\*\*)?ZSF-Referenzen(?:[ \t]+[·–—-][ \t]+Grundlage der Lösung)?(?:\*\*)?[ \t]*\r?\n/i.exec(text);
	if (!heading) return;
	const rest = text.slice(heading[0].length);
	const separator = /^[ \t]*-{3,}[ \t]*\r?\n/m.exec(rest);
	if (!separator) return streaming ? { references: rest, answer: "" } : undefined;
	const references = rest.slice(0, separator.index).trim();
	const answer = rest.slice(separator.index + separator[0].length).trimStart();
	if (references && (streaming || answer)) return { references, answer };
}

function ReferenceBlock({ parts, chatId }: { parts: NonNullable<ReturnType<typeof splitReferences>>; chatId?: string }) {
	const { appearance } = useAppearance();
	const storageKey = chatId ? `lh:references-open:${chatId}` : undefined;
	const [openOverride, setOpenOverride] = useState<boolean>();
	const open = openOverride ?? !appearance.collapseReferences;

	// Read when this block first appears, including during streaming. Already
	// mounted blocks keep their own state when another block is toggled.
	useLayoutEffect(() => {
		if (!storageKey) return;
		try {
			const saved = window.sessionStorage.getItem(storageKey);
			if (saved === "1" || saved === "0") setOpenOverride(saved === "1");
		} catch { /* Storage is optional for the current disclosure. */ }
	}, [storageKey]);

	return <details open={open} className="mb-4 border-b border-border/60 pb-2">
		<TranscriptSummary title="Originalstellen und Fundstellen ein- oder ausblenden" onClick={event => {
			event.preventDefault();
			const next = !open;
			setOpenOverride(next);
			if (!storageKey) return;
			try { window.sessionStorage.setItem(storageKey, next ? "1" : "0"); }
			catch { /* The current disclosure still works. */ }
		}}>
			<TranscriptChevron /> {parts.answer ? "ZSF-Referenzen" : "ZSF-Referenzen werden erstellt…"}
		</TranscriptSummary>
		<div className="mt-3"><MessageResponse className="lh-references" streaming={!parts.answer}>{parts.references}</MessageResponse></div>
	</details>;
}

export const AnswerText = memo(function AnswerText({ text, streaming, chatId }: { text: string; streaming: boolean; chatId?: string }) {
	const parts = splitReferences(text, streaming);
	if (!parts) return <MessageResponse streaming={streaming}>{text}</MessageResponse>;
	return <>
		<ReferenceBlock key={chatId} chatId={chatId} parts={parts} />
		{parts.answer && <MessageResponse streaming={streaming}>{parts.answer}</MessageResponse>}
	</>;
});
