"use client";

import { useChatDrafts } from "./chat-drafts";
import { useTwf, type TwfMode } from "./twf";
import type { HybridControlsValue } from "./hybrid-controls";

export interface DraftPick { id: string; name: string; statement: string }
interface DraftChoices {
	hybrid?: HybridControlsValue;
	entryMode?: "practice" | "teach";
	picks?: DraftPick[];
	twf?: TwfMode;
}

export function useStartDraft(scope: string) {
	const drafts = useChatDrafts(scope, true);
	const draft = drafts.field("composer");
	const choices = draft.data<DraftChoices>() ?? {};
	const update = (patch: Partial<DraftChoices>) => draft.setData({ ...draft.data<DraftChoices>(), ...patch });
	const twf = useTwf(undefined, { mode: choices.twf ?? "off", select: mode => update({ twf: mode }) });
	return { drafts, draft, choices, update, twf };
}
