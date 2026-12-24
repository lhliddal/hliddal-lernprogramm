"use client";

import { ModelControl } from "./model-picker";
import type { Twf } from "./twf";
import { useStartDraft, type DraftPick } from "./start-draft";
import { useLearnerImageClipboard, type LearnerImageClipboard } from "./learner-image-clipboard";
import { useComposerSettings, ComposerSettings } from "./composer-settings";
import { SessionStartStatus, type SessionStartPhase } from "./preparation-status";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary, useSurfaceChromeStyle } from "./plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { Conversation, ConversationContent, ConversationEmptyState } from "@/components/ai-elements/conversation";
import { Composer } from "@/components/composer";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { SetupDialog } from "@/components/setup-dialog";
import { useModelSetup, openingModel, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { StatsBar } from "@/components/stats-bar";
import { ChainTableOverlay } from "@/components/chain-table.tsx";
import { ComposerSetup, NodePickerControl } from "@/components/composer-actions";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { SessionStarter } from "@/components/start-session";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";
import { HybridControls, HYBRID_DEFAULTS, type HybridControlsValue } from "./hybrid-controls";
import type { ChatSettings, GraphSnapshot } from "@/src/core";

/** The draft's pick set (owner round 10): the SAME shape the home pick
 *  bar lifts — resolved nodes as the learner SAW them at pick time. */
export type { DraftPick } from "./start-draft";

/**
 * The sessionless draft view at /chat/new (owner, 2026-09-13): "+ New
 * session" opens THIS, never a created record — a session comes to exist
 * on the first explicit send. A text opening becomes
 * the session's title (the exact create-then-redirect contract the home
 * composer established). Visually identical to a fresh chat: same header
 * (title + probe chip), the same empty state, the same composer blob +
 * stats dock. The draft's model control binds the strong slot (the
 * new-session default); the created session is stamped from it
 * server-side (per-session models, owner 2026-09-28).
 */

const DOCK = "mx-auto w-full max-w-[46rem] px-4";

/**
 * Create, safely hand over the full opening draft, then return a short
 * /chat/<id> target. Storage/creation failures leave the caller's draft
 * intact. A per-composer starter reuses an already-created session on an
 * unchanged retry. The server stamps settings at birth; no settings PUT.
 */
export async function startDraftSession(
	text: string,
	fetchLike: typeof fetch,
	mode?: "practice",
	picks?: readonly DraftPick[],
	starter = new SessionStarter(),
	settingsIdentity?: string,
	files: readonly File[] = [],
	signal?: AbortSignal,
	hybrid?: HybridControlsValue,
	learningIsolated?: boolean,
): Promise<string> {
	const t = text.trim();
	const selectedMode = hybrid?.selection ?? mode;
	return starter.start(
		{
			title: t,
			...(selectedMode === "practice" ? { kind: "practice" as const } : {}),
			...(!learningIsolated && picks?.length ? { graphContext: { propositions: picks } } : {}),
			...(hybrid ? { hybrid } : {}),
			...(learningIsolated ? { learningIsolated: true } : {}),
		},
		fetchLike,
		settingsIdentity,
		files,
		signal,
	);
}

/** The pure shell (no router) — the render-test seam: the draft view's
 *  visible surface, assembled from the same pieces a fresh chat shows. */
/* The shell owns the recorder. Its parent owns the current draft. */
export function DraftShell({
	twf,
	busy,
	text,
	onChange,
	onSend,
	startError = false,
	ready = true,
	startPhase,
	clipboard,
	setupCta,
	learningControls,
	mode = "teach",
	isolated = false,
	picks = [],
	onOpenPicker,
	onClearPicks,
	overlay,
}: {
	busy: boolean;
	text: string;
	onChange: (v: string) => void;
	onSend: (captureImages?: CaptureClipboardSubmission) => void;
	startError?: boolean;
	ready?: boolean;
	startPhase?: SessionStartPhase;
	clipboard?: LearnerImageClipboard;
	/** The current mode determines the draft presentation. */
	mode?: "teach" | "practice";
	isolated?: boolean;
	/** The first-run CTA (fix wave chunk B): the same "Set up your models"
	 *  affordance home carries, rendered above the draft shell — passed by
	 *  NewSession, which owns the configured state and the SetupDialog. */
	setupCta?: ReactNode;
	twf?: Twf;
	learningControls?: (picker: ReactNode, modeHost: HTMLDivElement | null, subjectHost: HTMLDivElement | null) => ReactNode;
	/** THE PICK BAR (owner round 10): the SAME pill the home screen
	 *  carries above its composer — dashed "Pick nodes" when empty,
	 *  count + Clear when picked. The draft screen has
	 *  no graph behind it, so the picker opens the standalone chain-table
	 *  overlay over fetched snapshot data (owned by NewSession). */
	picks?: DraftPick[];
	onOpenPicker?: () => void;
	onClearPicks?: () => void;
	/** THE PICKER SLOT (owner round 10b): the chain-table overlay hosts
	 *  INSIDE the content column's relative container — the same law as
	 *  the graph view (the overlay fills its column, never the sidebar).
	 *  Passed as a node so the pick state stays in NewSession. */
	overlay?: ReactNode;
}) {
	const controller = useOptionalInteractionLayers();
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLElement>(null);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === "/chat/new", viewKey: `/chat/new:${mode === "practice" ? "practice" : "teach"}`, bodyRef, frameRef, panelRef, panelView: ["draft", mode === "practice" ? "practice" : "teaching"] });
	const [subjectHost, setSubjectHost] = useState<HTMLDivElement | null>(null);
	const [modeHost, setModeHost] = useState<HTMLDivElement | null>(null);
	const chromeStyle = useSurfaceChromeStyle(surfaceTarget);
	// Voice dictation (STT wave, 2026-09-17): finals append at the end of the
	// draft text (via the parent's onChange — the truth lives there); the
	// strip lives in the stats bar's middle slot.
	// Tab navigates INTO the composer (owner, keyboard round 2026-10-06):
	// the only text field on this surface — the cycle's whole chain.
	const cycleComposer = useCallback((): readonly HTMLElement[] =>
		Array.from(document.querySelectorAll<HTMLElement>('[data-testid="composer"] [data-file-path-input]')),
		[]);
	useFieldCycle(cycleComposer);
	const dictation = useDictation({
		append: (t) => onChange(joinDictation(text, t)),
	});
	// A send includes final transcription segments received while stopping.
	const picker = !isolated && <NodePickerControl count={picks.length} disabled={busy} onOpen={onOpenPicker} onClear={onClearPicks} />;
	const handleSend = (captureImages?: CaptureClipboardSubmission) => {
		if (dictation.active) {
			// Failed transcription stays visible in the dictation bar, with the draft intact.
			void dictation.finish().then(() => onSend(captureImages), () => {});
			return;
		}
		onSend(captureImages);
	};
	/* Run end focuses the composer (owner, 2026-10-01): the hands are on
	 * the keyboard from the stop — falling edge of `active` only. */
	const composerInputRef = useRef<HTMLDivElement>(null);
	const dictationWasActiveRef = useRef(false);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			if (isInteractionScopeEligible(composerInputRef.current, controller)) composerInputRef.current!.focus();
		}
	}, [dictation.active, controller]);
	return (
		/* CHROME-LESS CREATION SURFACE (owner round 11, 2026-10-05): the
		 * drafts join home's register — no TopBar, no title (the serif title
		 * always names a session; a draft has none). Home's proven pattern
		 * verbatim: a drag mask first in the DOM, a floating reopen toggle
		 * (the only pointer-events-auto spot), the empty state carrying the
		 * orientation. The chain picker then owns the column top exactly
		 * like the graph view's — no stacked bars. */
		<div ref={frameRef} data-page-frame="" className="flex h-dvh min-w-0">
			<div className="relative flex min-w-0 flex-1">
			{/* Window-drag strip — deliberately FIRST in the DOM (the mask
			    law: no-drag subtraction resolves by DOM order, so every
			    carved control later in the tree subtracts correctly). */}
			<div className="lh-drag absolute inset-x-0 top-0 h-13" aria-hidden="true" />
			<div className="flex min-w-0 flex-1 flex-col">
				<div ref={bodyRef} data-page-main-body="" className="relative flex min-h-0 flex-1">
					{/* The pointer-events pattern (953b22b): the sticky wrapper is
					    pointer-events-none so nothing here blocks the empty-state
					    area; the blob and the stats row re-enable it themselves. */}
					<div className="pointer-events-none sticky bottom-0 mt-auto min-w-0 flex-1">
						<Conversation className="h-full min-w-0 flex-1" initial="instant">
							<ConversationContent className="min-h-full gap-0 p-0">
								<ConversationEmptyState
									title={mode === "practice" ? "Neue Übungssitzung" : "Neue Sitzung"}
									description={
										mode === "practice"
											? isolated
												? "Beschreibe, was du üben möchtest, oder bring eine eigene Aufgabe mit."
												: "Wähle Knoten im Wissensgraphen, beschreibe dein Übungsziel oder bring eine eigene Aufgabe mit."
											: "Stelle eine Frage, hänge Unterlagen an oder beschreibe dein Lernziel."
									}
								/>
							</ConversationContent>
						</Conversation>
						<div className="lh-glass-dock py-2">
							<div className={DOCK}>
								<ComposerSetup setup={setupCta} />
								{startError && <p role="alert" className="pointer-events-auto mb-2 text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
								<SessionStartStatus phase={startPhase} />
								<div data-attachment-composer="" className="pointer-events-auto overflow-hidden rounded-2xl border bg-card">
									<Composer globalSubmit clipboard={clipboard} twf={twf} modelControl={<ModelControl />}
										subjectSlot={<div ref={setSubjectHost} className="min-w-0 max-w-[48%] empty:hidden" />}
										busy={false}
										starting={busy}
										value={text}
										onChange={onChange}
										onSend={handleSend}
										onStop={() => {}}
										canSend={ready}
										inputRef={composerInputRef}
										autoFocus
										onEscape={dictation.active ? dictation.cancel : undefined}
										// The opening question, same as the graph view's new-session
										// input (owner refinement round, 2026-09-24) — no lesson has
										// started yet, so the composer must not read like one is in
										// flight.
										placeholder={mode === "practice" ? "Was möchtest du üben?" : "Stelle eine Frage oder beschreibe dein Lernziel"}
									/>
								</div>
								<StatsBar modelInComposer trailingSlot={learningControls ? learningControls(picker, modeHost, subjectHost) : picker}
									dictationSlot={(dictation.active || dictation.error) && <DictationBar dictation={dictation} disabled={busy} />}
									turns={[]}
								/>
							</div>
						</div>
					</div>
					<SurfaceRegion target={surfaceTarget}>{!isolated && overlay}</SurfaceRegion>
				</div>
			</div>
			{/* Only the header controls intercept pointer input. */}
			<header style={chromeStyle} className="pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2">
				<div ref={setModeHost} className="lh-no-drag ml-auto min-w-0" />
				<RightPanelRevealButton target={surfaceTarget} floating />
			</header>
			</div>
			<RightPanelRegion regionRef={panelRef} />
		</div>
	);
}

export function NewSession({ initialConfigured, mode = "teach", isolated = false }: { initialConfigured: boolean; mode?: "teach" | "practice"; isolated?: boolean }) {
	const entrySelection = mode === "practice" ? "practice" : "auto";
	const { drafts, draft, choices, update, twf } = useStartDraft(isolated ? "new-isolated" : "new");
	const settings = useComposerSettings();
	const hybrid: HybridControlsValue = {
		...HYBRID_DEFAULTS, ...choices.hybrid,
		selection: choices.entryMode === mode ? choices.hybrid?.selection ?? entrySelection : entrySelection,
	};
	const setHybrid = (value: HybridControlsValue) => update({ hybrid: value, entryMode: mode });
	const router = useRouter();
	const [startPhase, setStartPhase] = useState<SessionStartPhase>();
	const busy = !!startPhase;
	const clipboard = useLearnerImageClipboard(!busy, draft.images);
	const startingRef = useRef<AbortController | null>(null);
	useLayoutEffect(() => () => startingRef.current?.abort(), []);
	const starterRef = useRef(new SessionStarter());
	const [startError, setStartError] = useState(false);
	// THE PICK BAR (owner round 10): the draft's lifted pick set + the
	// snapshot the standalone chain-table picker reads. Lazy — the graph
	// is fetched on FIRST open only, then reused.
	const picks = choices.picks ?? [];
	const applyPicks = (picks: DraftPick[]) => update({ picks });
	const [pickerOpen, setPickerOpen] = useState(false);
	const [snapshot, setSnapshot] = useState<GraphSnapshot | null>(null);
	const openPicker = () => {
		if (snapshot) {
			setPickerOpen(true);
			return;
		}
		void fetch("/api/graph")
			.then((r) => r.json() as Promise<GraphSnapshot>)
			.then((snap) => {
				setSnapshot(snap);
				setPickerOpen(true);
			})
			.catch(() => {
				/* an unreachable graph leaves the draft usable — pickless */
			});
	};

	// First-run gate (model-slots wave, owner 2026-09-20): the send
	// INTERCEPTS into the setup flow while unconfigured — no defaults for
	// 33 providers, chats cannot start. The draft stays in the textarea;
	// Save stores the slots and never sends (owner ruling 2026-10-09) —
	// the learner sends the draft themselves.
	const { configured, zeroKeys } = useModelSetup(initialConfigured);
	const [setupOpen, setSetupOpen] = useState(false);

	const send = async (captureImages?: CaptureClipboardSubmission) => {
		if (!drafts.ready || startingRef.current) return;
		const text = draft.text.trim();
		const files = captureImages?.().files ?? [];
		const empty = !text && !files.length;
		const start = new AbortController();
		startingRef.current = start;
		setStartPhase("opening");
		setStartError(false);
		try {
			if (!await settings.ready()) {
				startingRef.current = null;
				setStartPhase(undefined);
				return;
			}
			const model = await openingModel(empty, configured);
			start.signal.throwIfAborted();
			if (model.action !== "start") {
				startingRef.current = null;
				setStartPhase(undefined);
				if (model.action === "setup") setSetupOpen(true);
				else requestAnimationFrame(openModelPicker);
				return;
			}
			if (empty) setStartPhase(hybrid.subject ? "subject" : "local");
			const target = await startDraftSession(empty ? "" : twf.message(text), fetch, undefined, picks,
				starterRef.current, model.identity, files, start.signal, hybrid, isolated);
			start.signal.throwIfAborted();
			twf.startChat(target, empty);
			draft.clear();
			router.push(target);
		} catch {
			startingRef.current = null;
			setStartPhase(undefined);
			if (!start.signal.aborted) setStartError(true);
		}
	};

	return (
		<ComposerSettings.Provider value={settings}>
			<DraftShell twf={twf}
				learningControls={(picker, host, field) => <><HybridControls subjectHost={field} modeHost={host} value={hybrid} isolated={isolated} onChange={setHybrid}
					onIsolate={() => window.location.assign("/chat/new?isolated=1")} disabled={busy}>{picker}</HybridControls>
					<div className="pointer-events-auto empty:hidden"><settings.Status /></div>
					{!drafts.ready && <p role="status" className="mb-1 px-2 text-xs text-muted-foreground">Entwurf wird geladen …</p>}
					{drafts.error && <p role="alert" className="mb-2 text-sm text-destructive">{drafts.error}</p>}</>}
				busy={busy}
				startError={startError}
				startPhase={startPhase}
				ready={drafts.ready}
				clipboard={clipboard}
				text={draft.text}
				onChange={v => draft.save(v)}
				onSend={send}
				mode={hybrid.selection === "practice" ? "practice" : "teach"}
				isolated={isolated}
				picks={picks}
				onOpenPicker={openPicker}
				onClearPicks={() => applyPicks([])}
				overlay={
					// THE PICKER (owner round 10b): hosted INSIDE the content
					// column — absolute inset-0 resolves to the column's relative
					// container, the same confinement the graph view gives it;
					// never over the sidebar or the traffic lights.
					<ChainTableOverlay
						open={pickerOpen}
						nodes={snapshot?.propositions ?? []}
						chains={snapshot?.chains ?? []}
						sessions={snapshot?.sessions ?? {}}
						fileSources={snapshot?.fileSources ?? {}}
						onClose={() => setPickerOpen(false)}
						selectMode
						controlledSelection={new Set(picks.map((p) => p.id))}
						onSelectionChange={(ids) => {
							const byId = new Map((snapshot?.propositions ?? []).map((n) => [n.id, n]));
							const next: DraftPick[] = [];
							for (const id of ids) {
								const n = byId.get(id);
								if (n) next.push({ id: n.id, name: n.name, statement: n.statement });
							}
							applyPicks(next);
						}}
					/>
				}
				setupCta={
					zeroKeys ? (
						<ZeroKeysPill inline onOpen={() => setSetupOpen(true)} />
					) : (
						!configured && (
							<button title="Anbieter wählen und Modelle einrichten"
								type="button"
								data-testid="setup-cta"
								onClick={() => setSetupOpen(true)}
								className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
							>
								Modelle einrichten
							</button>
						)
					)
				}
			/>
			{/* First-run setup: the send interception's landing surface — stage
			    1 is the self-contained first-key screen (zero-keys wave). */}
			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
					// Save only saves (owner ruling 2026-10-09): the draft
					// waits in the composer; the learner sends it.
				}}
				/>
		</ComposerSettings.Provider>
	);
}
