"use client";

import { useMemo, useRef, useState } from "react";
import { SessionStarter } from "./start-session";
import type { SessionStartPhase } from "./preparation-status";
import { useLearnerImageClipboard } from "./learner-image-clipboard";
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
	const [startPhase, setStartPhase] = useState<SessionStartPhase>();
	const clipboard = useLearnerImageClipboard(startPhase !== "opening", draft.images);
	const picking = useRef<Promise<void> | null>(null);
	const onPickerOpen = () => {
		let finish!: () => void;
		picking.current = new Promise<void>(resolve => { finish = resolve; });
		return () => { picking.current = null; finish(); };
	};
	const starter = useMemo(() => new SessionStarter(async signal => {
		// Keep the editor mounted until a native selection has inserted its paths.
		if (picking.current) await picking.current;
		signal?.throwIfAborted();
		setStartPhase("opening");
		return draft;
	}), [draft]);
	return { drafts, draft, choices, update, twf, startPhase, setStartPhase, clipboard, starter, onPickerOpen: startPhase ? onPickerOpen : undefined };
}
