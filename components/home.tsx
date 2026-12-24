"use client";

import { ModelControl } from "./model-picker";
import { useStartDraft, type DraftPick } from "./start-draft";
import { useLearnerImageClipboard } from "./learner-image-clipboard";
import { useComposerSettings, ComposerSettings } from "./composer-settings";
import { SessionStartStatus, type SessionStartPhase } from "./preparation-status";
import { restoreWritingFocus } from "./writing-focus";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SurfaceRegion, usePageSurfaceBoundary, useSurfaceChromeStyle } from "./plugin-surfaces";
import { RightPanelRegion, RightPanelRevealButton } from "./right-panel";
import { DumbbellIcon } from "lucide-react";
import { GraphView } from "@/components/graph-view";
import { MinimalHome } from "@/components/minimal-home";
import { SetupDialog } from "@/components/setup-dialog";
import { ComposerSetup, NodePickerControl } from "@/components/composer-actions";
import { useModelSetup, openingModel, openModelPicker, ZeroKeysPill } from "@/components/setup-cta";
import { DictationBar, joinDictation, useDictation } from "@/components/dictation";
import { useFieldCycle } from "@/components/field-cycle";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { StatsBar } from "@/components/stats-bar";
import { OPENING_PROMPT_FAILURE } from "@/components/opening-prompt";
import { Composer } from "@/components/composer";
import { HYBRID_DEFAULTS, SubjectPicker, useSubjects } from "./hybrid-controls";
import { SessionStarter } from "@/components/start-session";
import type { CaptureClipboardSubmission } from "./plugin-submission-adapters";
import type { TurnUsage } from "@/src/core";

const TOP_ROW = "pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2";

/**
 * Home — the knowledge graph is the main view, full-bleed edge to edge
 * (owner, graph-view round 1): the canvas owns the whole column, running
 * under the header and the new-session dock, both of which float over it
 * with no gradient scrims. Sessions live in the toggleable sidebar.
 */
export function Home({
	initialConfigured,
	rendering = true,
}: {
	initialConfigured: boolean;
	/** GRAPH RENDERING off (owner, 2026-10-06): the home's main view is
	 * the chains view, not the canvas. Read server-side per navigation —
	 * changing the setting applies on the next visit home. */
	rendering?: boolean;
}) {
	const controller = useOptionalInteractionLayers();
	const router = useRouter();
	const pathname = usePathname();
	const bodyRef = useRef<HTMLDivElement>(null);
	const frameRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLElement>(null);
	const surfaceTarget = usePageSurfaceBoundary({ active: pathname === "/", viewKey: "/", bodyRef, frameRef, panelRef, panelView: ["home"] });
	const chromeStyle = useSurfaceChromeStyle(surfaceTarget);
	const [folderFilterSlot, setFolderFilterSlot] = useState<HTMLElement | null>(null);
	const { drafts, draft, choices, update, twf } = useStartDraft("home");
	const settings = useComposerSettings();
	// First-run gate (model-slots wave, owner 2026-09-20): chats cannot
	// start until the user has picked all three slots — no defaults for
	// 33 providers. The dock shows the CTA while unconfigured; submitting
	// a topic opens the setup dialog WITH THE DRAFT PRESERVED (Save
	// stores slots only; the learner sends the message themselves).
	const { configured, zeroKeys } = useModelSetup(initialConfigured);
	const [setupOpen, setSetupOpen] = useState(false);
	// Voice dictation (STT wave, 2026-09-17): finals append at the end of the
	// topic draft; the strip lives in the stats bar's middle slot.
	const dictation = useDictation({
		append: t => draft.save(joinDictation(draft.text, t)),
	});
	const [startPhase, setStartPhase] = useState<SessionStartPhase>();
	const busy = !!startPhase;
	const clipboard = useLearnerImageClipboard(!busy, draft.images);
	const startingRef = useRef<AbortController | null>(null);
	useLayoutEffect(() => () => startingRef.current?.abort(), []);
	const hybrid = choices.hybrid ?? HYBRID_DEFAULTS;
	const subject = hybrid.subject ?? "";
	const setSubject = (subject: string) => update({ hybrid: { ...hybrid, subject } });
	const [subjectHost, setSubjectHost] = useState<HTMLDivElement | null>(null);
	const subjects = useSubjects(subject);
	const starterRef = useRef(new SessionStarter());
	const [startError, setStartError] = useState(false);
	/* Run end focuses the topic input (owner, 2026-10-01): the hands are on
	 * the keyboard from the stop. Falling edge only; this surface's only
	 * dictation target IS this textarea, so no case-split is needed. */
	const topicInputRef = useRef<HTMLDivElement>(null);
	// Tab navigates INTO the topic composer (owner, keyboard round
	// 2026-10-06): the only text field on this surface.
	const cycleTopicField = useCallback(
		(): readonly HTMLElement[] => (topicInputRef.current ? [topicInputRef.current] : []),
		[],
	);
	useFieldCycle(cycleTopicField);
	const dictationWasActiveRef = useRef(false);
	useEffect(() => {
		if (dictation.active) {
			dictationWasActiveRef.current = true;
		} else if (dictationWasActiveRef.current) {
			dictationWasActiveRef.current = false;
			if (isInteractionScopeEligible(topicInputRef.current, controller)) topicInputRef.current!.focus();
		}
	}, [dictation.active, controller]);

	/* PRACTICE MODE (owner, 2026-10-04): the graph composer's teach |
	 *  practice switch — practice creates a kind:"practice" session and
	 *  may carry proposition picks from the chain table (the chip above
	 *  the composer opens the picker; the picks seed the opening prompt).
	 *  Not enforcing any input format — the picks are a convenience. */
	const mode = hybrid.selection === "practice" ? "practice" : "teach";
	const setMode = (mode: "teach" | "practice") => update({ hybrid: { ...hybrid, selection: mode === "practice" ? "practice" : "auto" } });
	const practiceProps = choices.picks ?? [];
	const setPracticeProps = (picks: DraftPick[]) => update({ picks });
	const [chainSelectOpen, setChainSelectOpen] = useState(false);
	// The chain table is CONTROLLED off this id set (the lifted pick).
	const pickedIds = useMemo(() => new Set(practiceProps.map((p) => p.id)), [practiceProps]);

	// Finish any recording before deciding whether this is an empty start.
	const start = (captureImages?: CaptureClipboardSubmission) => {
		if (!dictation.active) {
			void begin(captureImages);
			return;
		}
		// The recorder displays its error; do not start a session with a partial draft.
		void dictation.finish().then(() => begin(captureImages), () => {});
	};
	const begin = async (captureImages?: CaptureClipboardSubmission) => {
		if (!drafts.ready || startingRef.current) return;
		const t = draft.text.trim();
		const files = captureImages?.().files ?? [];
		const empty = !t && !files.length;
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
			// The map context (owner, 2026-10-04): picks in EITHER mode ride
			// the CREATION as graphContext — the server writes a
			// graph-context marker as message[0] (a separate custom message
			// before the learner's first user message, propositions + the
			// chains among them); the prompt stays the learner's own words.
			if (empty) setStartPhase(subject ? "subject" : "local");
			const target = await starterRef.current.start({
				title: empty ? "" : twf.message(t),
				...(subject ? { hybrid: { ...HYBRID_DEFAULTS, subject, selection: mode === "practice" ? "practice" : "auto" } } : {}),
				...(mode === "practice" ? { kind: "practice" } : {}),
				...(practiceProps.length > 0 ? { graphContext: { propositions: practiceProps } } : {}),
			}, fetch, model.identity, files, start.signal);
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
		<div ref={frameRef} data-page-frame="" className="flex h-dvh min-w-0">
			<div className="relative min-w-0 flex-1">
			{/* Window-drag strip (merged chrome, owner 2026-09-17): a dedicated
			    mask element, deliberately FIRST in the DOM. Electron's app-region
			    mask resolves by DOM order — a no-drag element subtracts only drag
			    regions that came EARLIER in the tree — not by z-index, so the
			    header's old inline drag region (after <main>) re-added itself over
			    the graph chrome row's carve-out and the buttons dragged the window.
			    Placed first, every carved control (chrome row, node detail card,
			    the folder filter) comes later and subtracts correctly. Pure mask: it
			    never needs to receive events — the mask routes the pixels. */}
			<div className="lh-drag absolute inset-x-0 top-0 h-13" aria-hidden="true" />

			{/* The main view — full-bleed (owner, graph-view round 1): no
			    padding on any side; it runs from the sidebar to the right edge
			    and from the bottom to the top, under everything else. With
			    rendering OFF (graph.rendering, owner 2026-10-06) it is the
			    MINIMAL HOME — a quiet knowledge-base summary + the graph
			    chrome's survivors; data, extraction, and the pick flow are
			    untouched, and the chain table stays behind its button. */}
			<div ref={bodyRef} data-page-main-body="" className="absolute inset-0 flex">
			<div className="relative min-w-0 flex-1">
			<main className="absolute inset-0">
				{rendering ? (
					<GraphView
						folderFilterSlot={folderFilterSlot}
						chainSelectOpen={chainSelectOpen}
						practiceSelection={pickedIds}
						onPracticeSelectionChange={setPracticeProps}
						onChainSelectClose={() => setChainSelectOpen(false)}
					/>
				) : (
					<MinimalHome
						chainSelectOpen={chainSelectOpen}
						practiceSelection={pickedIds}
						onPracticeSelectionChange={setPracticeProps}
						onChainSelectClose={() => setChainSelectOpen(false)}
					/>
				)}
			</main>

			{/* New session — same floating blob as the chat composer, docked
			    OVER the graph (no gradient: the graph runs clean under it to the
			    bottom edge). Matches chat.tsx's DOCK geometry (max-w-[46rem]
			    px-4) so nothing shifts when a session starts (owner). */}
			<div className="pointer-events-none absolute inset-x-0 bottom-0 pb-5">
				<div className="pointer-events-auto mx-auto w-full max-w-[46rem] px-4">
					<ComposerSetup
						setup={zeroKeys ? (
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
						)}
					/>
					<div className="mb-1 flex flex-wrap items-center gap-1 px-1">
						<SubjectPicker subjectHost={subjectHost} catalog={subjects} disabled={busy} onChange={setSubject} />
						{(practiceProps.length > 0 || mode === "practice") && (
							<NodePickerControl count={practiceProps.length} disabled={busy}
								onOpen={() => setChainSelectOpen(true)} onClear={() => setPracticeProps([])} />
						)}
					</div>
					<settings.Status />
					{!drafts.ready && <p role="status" className="mb-1 px-2 text-xs text-muted-foreground">Entwurf wird geladen …</p>}
					{drafts.error && <p role="alert" className="mb-2 text-sm text-destructive">{drafts.error}</p>}
					{startError && <p role="alert" className="mb-2 text-sm text-destructive">{OPENING_PROMPT_FAILURE}</p>}
					<SessionStartStatus phase={startPhase} />
					<div data-attachment-composer="" className="rounded-2xl border bg-card shadow-lg">
						<Composer globalSubmit clipboard={clipboard} twf={twf} modelControl={<ModelControl />}
							subjectSlot={<div ref={setSubjectHost} className="min-w-0 max-w-[48%] empty:hidden" />}
							inputRef={topicInputRef}
							value={draft.text}
							onChange={v => draft.save(v)}
							onSend={start}
							onStop={() => {}}
							busy={false}
							starting={busy}
							canSend={drafts.ready}
							sendLabel="Sitzung starten"
							onEscape={dictation.active ? dictation.cancel : undefined}
							placeholder={mode === "practice" ? "Was möchtest du üben?" : "Was möchtest du lernen?"}
							autoFocus
						/>
					</div>
					<StatsBar modelInComposer
						dictationSlot={(dictation.active || dictation.error) && <DictationBar dictation={dictation} disabled={busy} />}
						turns={[] as TurnUsage[]}
						leadingSlot={
							<div className="flex items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5" data-testid="home-mode-switch">
								{(["teach", "practice"] as const).map((m) => (
									<button title={m === "practice" ? "Mit einer Übungsaufgabe beginnen" : "Geführte Lektion starten"}
										key={m}
										type="button"
										data-testid={`home-mode-${m}`}
										disabled={busy}
										onClick={event => { setMode(m); restoreWritingFocus(event.currentTarget); }}
										className={
											"flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] uppercase tracking-wider transition-colors " +
											(mode === m
												? "bg-accent text-foreground"
												: "text-muted-foreground hover:text-foreground")
										}
									>
										{m === "practice" ? <DumbbellIcon aria-hidden="true" className="size-3" /> : null}
										{m === "teach" ? "Lernen" : "Üben"}
									</button>
								))}
							</div>
						}
					/>
				</div>
			</div>

			{/* Match the header's geometry and paint order over the composer,
			    without raising the trigger above native graph overlays. */}
			{rendering && (
				<div className={`${TOP_ROW} lh-native-window-clearance`}>
					<div ref={setFolderFilterSlot} data-testid="graph-folder-filter-slot" className="pointer-events-auto empty:hidden" />
				</div>
			)}
			</div>
			<SurfaceRegion target={surfaceTarget} />
			</div>
			{/* Floating host chrome stays outside page-content coverage, after
			    the region at the same owned-surface rank. The drag mask remains
			    first so later controls retain their Electron no-drag carve-outs. */}
			<header style={chromeStyle} className={TOP_ROW}>
				<RightPanelRevealButton target={surfaceTarget} floating />
			</header>
			</div>
			<RightPanelRegion regionRef={panelRef} />

			{/* First-run setup (unconfigured): the CTA's target and the send
			    interception's landing surface — stage 1 is the self-contained
			    first-key screen (zero-keys wave); Save never sends — the
			    draft stays for the learner to send (owner 2026-10-09). */}
			<SetupDialog
				open={setupOpen}
				onClose={() => setSetupOpen(false)}
				onDone={() => {
					setSetupOpen(false);
					// Save only saves: the draft waits in the composer.
				}}
				/>
		</div>
		</ComposerSettings.Provider>
	);
}
