"use client";

import { TwfButton, type Twf } from "./twf";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRightIcon, ArrowUpIcon, ListPlusIcon, SendHorizontalIcon, SquareIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useEnterSubmits } from "./enter-submits";
import { PathInput, focusPathInput } from "@/components/path-input";
import { Hint } from "./ui/hint";
import { AttachFilesButton } from "@/components/attach-files-button";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { LearnerImageStrip, useLearnerImageClipboard, type LearnerImageClipboard } from "./learner-image-clipboard";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";

/**
 * The chat composer — content row ONLY (the persistent rounded shell lives in
 * the chat view's overlay, so the shell can later morph chat → question
 * without remounting).
 *
 * Corner-radius math (concentric with the shell): shell rounded-2xl (16px) −
 * row padding p-1.5 (6px) = button rounded-[10px] = 25% of the 40px button.
 */
/** Only the explicit stop control may interrupt a running answer. */
export function enterAction(state: {
	busy: boolean;
	canSend: boolean;
	/** The between-problems pause is live: practice session, nothing
	 *  active, no turn/compaction in flight (the caller's fold). */
	nextProblem?: boolean;
}): "send" | "next" | "none" {
	if (state.canSend) return "send";
	if (state.busy) return "none";
	if (state.nextProblem) return "next";
	return "none";
}

/**
 * Session composer with local keystroke state. The owning Chat keeps the
 * current draft in a ref for send/dictation, so typing doesn't rerender the
 * transcript; revision signals explicit parent-driven draft resets.
 */
export function ChatSessionComposer({
	busy,
	value,
	revision,
	onChange,
	onSend,
	queueOnly,
	onStop,
	sendAllowed,
	dictationActive,
	autoFocus,
	inputRef,
	onEscape,
	placeholder,
	nextProblem,
	onNext,
	pendingInput = false,
	clipboard,
	twf,
	modelControl,
}: {
	busy: boolean;
	value: string;
	revision: number;
	onChange: (value: string) => void;
	onSend: (steer: boolean) => void;
	queueOnly?: boolean;
	onStop: () => void;
	sendAllowed: boolean;
	dictationActive: boolean;
	autoFocus?: boolean;
	inputRef?: React.RefObject<HTMLDivElement | null>;
	onEscape?: () => void;
	placeholder?: string;
	nextProblem?: boolean;
	onNext?: () => void;
	pendingInput?: boolean;
	modelControl?: React.ReactNode;
	twf?: Twf;
	clipboard?: LearnerImageClipboard;
}) {
	const [draft, setDraft] = useState(value);
	useLayoutEffect(() => { setDraft(value); }, [revision, value]);
	const canSend = draft.trim().length > 0 || dictationActive || pendingInput;
	const applyDraft = useCallback((next: string) => {
		setDraft(next);
		onChange(next);
	}, [onChange]);

	return (
		<Composer globalSubmit
			busy={busy}
			value={draft}
			onChange={applyDraft}
			onSend={() => onSend(false)}
			queueOnly={queueOnly}
			onSteer={() => onSend(true)}
			onStop={onStop}
			canSend={canSend}
			sendAllowed={sendAllowed}
			autoFocus={autoFocus}
			inputRef={inputRef}
			onEscape={onEscape}
			placeholder={placeholder}
			nextProblem={nextProblem}
			onNext={onNext}
			clipboard={clipboard}
			twf={twf}
			modelControl={modelControl}
		/>
	);
}

export function Composer({
	globalSubmit = false,
	busy,
	value,
	onChange,
	onSend,
	queueOnly,
	onStop,
	canSend: canSendWithoutImages,
	sendAllowed = true,
	onSteer,
	starting = false,
	onPickerOpen,
	sendLabel = "Senden",
	autoFocus,
	inputRef,
	onEscape,
	placeholder = "Frage, antworte oder gib die Richtung vor…",
	nextProblem = false,
	onNext,
	defaultDropTarget = true,
	fileInsertion = true,
	clipboard,
	twf,
	subjectSlot,
	modelControl,
}: {
	busy: boolean;
	value: string;
	onChange: (v: string) => void;
	globalSubmit?: boolean;
	onSend: (captureImages?: CaptureClipboardSubmission) => void;
	onSteer?: () => void;
	queueOnly?: boolean;
	onStop: () => void;
	canSend: boolean;
	sendAllowed?: boolean;
	/** Session creation locks the source snapshot until navigation or refusal. */
	starting?: boolean;
	onPickerOpen?: () => () => void;
	sendLabel?: string;
	autoFocus?: boolean;
	/** The page's handle to the textarea — the dictation-end focus (owner,
	 *  2026-10-01): a run ending hands the cursor to the bare composer. */
	inputRef?: React.RefObject<HTMLDivElement | null>;
	/** Escape while a dictation runs stops it (STT wave, 2026-09-17). No-op
	 *  when absent — Esc otherwise means nothing in the composer. */
	onEscape?: () => void;
	/** The textarea's placeholder (owner refinement round, 2026-09-24):
	 *  active sessions read "Ask, answer, or steer the lesson…"; the fresh
	 *  new-session page asks the graph view's opening question instead. */
	placeholder?: string;
	/** The practice pause is live (owner round 16): Enter on the empty
	 *  composer fires the next-problem signal instead of doing nothing —
	 *  the keyboard-first move-on. */
	nextProblem?: boolean;
	/** The signal's dispatcher (send({type:"next"})) — the chip and the
	 *  empty-Enter share it. */
	onNext?: () => void;
	/** Neutral plugin composers opt out without changing core defaults. */
	defaultDropTarget?: boolean;
	fileInsertion?: boolean;
	modelControl?: React.ReactNode;
	twf?: Twf;
	subjectSlot?: React.ReactNode;
	clipboard?: LearnerImageClipboard | false;
}) {
	const controller = useOptionalInteractionLayers();
	const local = useLearnerImageClipboard(clipboard === undefined && !starting);
	const images = clipboard === false ? undefined : clipboard ?? local;
	const hasDraft = canSendWithoutImages || !!images?.images.length;
	const canSend = sendAllowed && hasDraft;
	const queueEnabled = !!onSteer && busy;
	const followUp = queueEnabled && canSend;
	const [modifier, setModifier] = useState(false);
	useEffect(() => {
		if (!queueEnabled || queueOnly) return;
		const update = (event: KeyboardEvent) => setModifier(event.metaKey || event.ctrlKey);
		const reset = () => setModifier(false);
		window.addEventListener("keydown", update);
		window.addEventListener("keyup", update);
		window.addEventListener("blur", reset);
		return () => {
			window.removeEventListener("keydown", update);
			window.removeEventListener("keyup", update);
			window.removeEventListener("blur", reset);
			reset();
		};
	}, [queueEnabled, queueOnly]);
	const act = (steer = false) => {
		if (starting) return;
		const action = enterAction({ busy, canSend, nextProblem: sendAllowed && nextProblem });
		if (action === "send" && followUp && steer && !queueOnly) onSteer();
		else if (action === "send") onSend(images?.capture);
		else if (action === "next") onNext?.();
	};
	const formRef = useRef<HTMLFormElement>(null);
	useEnterSubmits(act, formRef, globalSubmit);
	const stop = busy && !hasDraft;
	const SendIcon = stop ? SquareIcon : !followUp ? ArrowUpIcon : modifier ? SendHorizontalIcon : ListPlusIcon;
	const buttonLabel = stop ? "Stopp" : !followUp ? sendLabel : modifier ? "Jetzt eingreifen" : "Einreihen";
	const hint = starting ? "Sitzung wird gestartet…"
		: stop ? "Laufende Antwort stoppen"
		: followUp && queueOnly ? "Enter zum Einreihen"
		: followUp ? "Enter zum Einreihen · ⌘/Ctrl+Enter für Steer"
		: busy ? "Während der Antwort Anweisungen senden"
		: `${sendLabel} mit Enter · Umschalt+Enter für eine neue Zeile`;
	const ownInputRef = useRef<HTMLDivElement>(null);
	const editorRef = inputRef ?? ownInputRef;
	return (
		<form ref={formRef}
			data-testid="composer"
			aria-busy={starting || undefined}
			inert={starting || undefined}
			className="flex flex-col gap-1.5 p-1.5"
			onSubmit={(e) => {
				e.preventDefault();
				if (stop) onStop();
				else {
					if (editorRef.current && document.activeElement !== editorRef.current) focusPathInput(editorRef.current);
					act();
				}
			}}
		>
			{images && <LearnerImageStrip clipboard={images} />}
			<div className={modelControl ? "@container flex flex-col" : "flex items-end gap-1.5"}>
				<PathInput
					ref={editorRef}
					value={value}
					onValueChange={onChange}
					onPasteImages={images?.onPasteImages}
					defaultDropTarget={defaultDropTarget}
					fileInsertion={fileInsertion}
					onKeyDown={(e) => {
						if (!isInteractionScopeEligible(e.currentTarget, controller)) return;
						// Esc ends dictation before anything else Esc might someday mean
						// here (the dictate decisions: click-again or Esc to stop).
						// stopPropagation claims the Esc (keyboard wave A): the
						// window-level chain must not also abort a turn under us.
						if (e.key === "Escape" && onEscape) {
							controller?.claimEscape(e);
							e.preventDefault();
							e.stopPropagation();
							onEscape();
							return;
						}
						// Chat convention: Enter sends, Shift+Enter is a newline.
						// ⌘/Ctrl+Enter also sends — the universal submit shortcut
						// across every input in the app (thinking field, answers).
						if (e.key === "Enter" && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229 && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
							e.preventDefault();
							if (!e.repeat) act(e.metaKey || e.ctrlKey);
						}
					}}
					placeholder={placeholder}
					autoFocus={autoFocus}
					className={cn("field-sizing-content lh-input max-h-48 min-w-0 flex-1 resize-none bg-transparent px-2.5 pt-2 outline-none placeholder:text-muted-foreground", modelControl ? "min-h-9 pb-1" : "min-h-10 pb-2")}
				/>
				<div className="flex max-w-full flex-wrap items-center gap-1">
					<AttachFilesButton editorRef={editorRef} onPickerOpen={onPickerOpen} />
					{twf && <TwfButton twf={twf} focusEditor={() => { if (editorRef.current) focusPathInput(editorRef.current); }}/>}
					{subjectSlot}
					<div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
						{modelControl}
						{nextProblem && sendAllowed && !busy && !hasDraft ? (
							<Hint label="Nächste Übungsaufgabe starten" binding="enter">
								<button
									type="submit"
									data-testid="next-problem-button"
									aria-label="Nächste Aufgabe"
									className="flex min-h-10 max-w-full items-center justify-center gap-1.5 rounded-[10px] bg-success px-4 @max-[11rem]:px-1 @max-[11rem]:wrap-anywhere font-ui text-xs font-medium uppercase tracking-wide text-background transition-colors hover:bg-success/85"
								>
									Nächste Aufgabe
									<ArrowRightIcon className="size-4" />
								</button>
							</Hint>
						) : (
							<Hint label={hint}>
								<button
									type="submit"
									aria-label={buttonLabel}
									onClick={event => {
										if (followUp && (event.metaKey || event.ctrlKey)) {
											event.preventDefault();
											act(true);
										}
									}}
									disabled={starting || (!stop && !canSend)}
									className={cn(
										"flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-[10px] transition-colors",
										followUp && !modifier ? "px-3" : "w-10",
										stop
											? "bg-secondary text-foreground hover:bg-accent"
											: "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40",
									)}
								>
									<SendIcon className={cn(stop ? "size-4" : "size-5", SendIcon === SendHorizontalIcon && "translate-x-px")} />
									{followUp && !modifier && <span className="text-sm font-medium @max-[20rem]:hidden">Einreihen</span>}
								</button>
							</Hint>
						)}
					</div>
				</div>
			</div>
		</form>
	);
}
