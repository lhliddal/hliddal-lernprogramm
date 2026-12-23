"use client";

import { memo } from "react";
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

export const AnswerText = memo(function AnswerText({ text, streaming }: { text: string; streaming: boolean }) {
	const { appearance } = useAppearance();
	const parts = splitReferences(text, streaming);
	if (!parts) return <MessageResponse streaming={streaming}>{text}</MessageResponse>;
	return <>
		<details open={!appearance.collapseReferences} className="mb-4 border-b border-border/60 pb-2">
			<TranscriptSummary title="Originalstellen und Fundstellen ein- oder ausblenden">
				<TranscriptChevron /> {parts.answer ? "ZSF-Referenzen" : "ZSF-Referenzen werden erstellt…"}
			</TranscriptSummary>
			<div className="mt-3"><MessageResponse className="lh-references" streaming={!parts.answer}>{parts.references}</MessageResponse></div>
		</details>
		{parts.answer && <MessageResponse streaming={streaming}>{parts.answer}</MessageResponse>}
	</>;
});
