"use client";

/** React owns graph data, controls and cards. The canvas owns projection and pointer input. */
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { createPortal } from "react-dom";
import { GraphFolderFilterControl, useGraphFolderSelection } from "@/components/graph-folder-filter";
import { useSourceDirectory } from "@/components/source-directory";
import { NotesImportControl, NotesImportErrors, NotesImportNotices, useNotesImport } from "@/components/notes-import.tsx";
import { PluginGraphActions } from "@/components/plugin-chrome";
import { useGraphDisplay } from "./settings/graph-display";
import Link from "next/link";
import { BrandWordmark } from "@/components/brand-wordmark";
import { ArrowLeftIcon, ArrowUpRightIcon, ChevronRightIcon, FileTextIcon, ListTreeIcon, Loader2Icon, MaximizeIcon, MessageSquareIcon, SearchIcon, XIcon } from "lucide-react";
import {
	filePathLabel, graphFolderIds, graphFolderVisibleIds, graphHierarchy, learningConnections, propositionSessionHref,
	type GraphCostSummary, type GraphNode, type GraphSnapshot, type SourceOrganization,
} from "@/src/core";
import { planCostLabel } from "@/components/usage-format";
import { CLUSTER_LIGHTNESS, GraphCanvasRenderer } from "./graph-canvas.ts";
import { useAppearance } from "@/components/settings/appearance";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { extractionPhaseLabel, useActivity, type FeedExtraction } from "@/components/activity-dock";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { MenuShell } from "@/components/menu-shell.tsx";
import { useInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { DeleteNodeDialog } from "@/components/delete-node-dialog.tsx";
import { GraphReviewControl } from "@/components/graph-review";
import { ChainTableOverlay } from "@/components/chain-table.tsx";
import { ToolContentResponse } from "@/components/ai-elements/message";
import { graphNodeMathPlugins } from "./graph-node-math";
import { Hint } from "@/components/ui/hint";
import { DEFAULT_RENDER_SETTINGS } from "@/src/core";

/** The new layout has its own world coordinates. Fit on the first visit. */
const CAMERA_STORAGE_KEY = "lh.graph.camera.v3";

/**
 * Pure filter predicate for the search panel: a node is visible when the
 * query is empty or matches its name, aliases or statement (case-insensitive).
 * Exported for tests; the visibility feed just consumes its verdict.
 */
export function isNodeVisible(node: Pick<GraphNode, "name" | "statement"> & { aliases?: string[] }, query: string): boolean {
	const q = query.trim().toLowerCase();
	if (!q) return true;
	return node.name.toLowerCase().includes(q) || node.statement.toLowerCase().includes(q)
		|| !!node.aliases?.some(alias => alias.toLowerCase().includes(q));
}

/** Search source names independently of a proposition's current topic. */
export function graphVisibleIds(
	snapshot: Pick<GraphSnapshot, "nodes" | "impLinks"> & Partial<Pick<GraphSnapshot, "clusters" | "sessions" | "fileSources" | "nodeSessions" | "edges">>,
	query: string,
	folderVisibleIds: ReadonlySet<string> | null,
	placements?: SourceOrganization["placements"],
): Set<string> {
	const visible = new Set<string>();
	const q = query.trim().toLowerCase();
	const inScope = (id: string) => folderVisibleIds === null || folderVisibleIds.has(id);
	const matches = (label?: string | null) => label?.toLowerCase().includes(q);
	const sources = new Set<string>();
	if (q) {
		for (const cluster of snapshot.clusters ?? []) {
			if (![cluster.label, cluster.parent, cluster.subjectTitle].some(matches)) continue;
			for (const id of cluster.members) if (inScope(id)) visible.add(id);
		}
		for (const [id, title] of Object.entries(snapshot.sessions ?? {})) {
			if (matches(title)) sources.add(id);
		}
		for (const [id, path] of Object.entries(snapshot.fileSources ?? {})) {
			if (matches(filePathLabel(path)) || matches(placements?.[id]?.name)) sources.add(id);
		}
	}
	for (const node of snapshot.nodes) {
		if (!inScope(node.id)) continue;
		if (isNodeVisible(node, q) || snapshot.nodeSessions?.[node.id]?.some(id => sources.has(id))) visible.add(node.id);
	}
	// A matching formula opens in its containing card, including in search.
	for (const { from, to, relation } of snapshot.edges ?? []) {
		if (relation === "Inhalt von" && visible.has(from) && inScope(to)) visible.add(to);
	}
	// A joint argument is visible exactly when all its propositions are.
	// Its generated statement may match a single premise or none of their aliases.
	for (const { id, premises, conclusion } of snapshot.impLinks) {
		if (inScope(id) && visible.has(conclusion) && premises.every(p => visible.has(p))) visible.add(id);
		else visible.delete(id);
	}
	return visible;
}

/** Patch search and review text in place so source renames preserve
 * the layout and any pending drag. Approved titles stay independent. */
export function renameSourcePatch(snapshot: Pick<GraphSnapshot, "sessions" | "clusters">, kind: "chat" | "file", id: string, title: string): boolean {
	if (kind === "chat") snapshot.sessions[id] = title;
	const cluster = snapshot.clusters.find(c => c.id === id);
	if (!cluster || cluster.reviewedTitle || cluster.label === null) return false;
	cluster.label = title;
	return true;
}

// ---- Color helpers (canvas wants hex, not oklch) ---------------------------

/** Resolve a CSS variable (oklch in this app) to #rrggbb via the canvas. */
function cssColorToHex(css: string): string {
	const canvas = document.createElement("canvas");
	canvas.width = 1;
	canvas.height = 1;
	const ctx = canvas.getContext("2d");
	if (!ctx) return "#888888";
	ctx.fillStyle = css;
	ctx.fillRect(0, 0, 1, 1);
	const { data } = ctx.getImageData(0, 0, 1, 1);
	return `#${[data[0]!, data[1]!, data[2]!]
		.map((v) => v.toString(16).padStart(2, "0"))
		.join("")}`;
}

function tokenHex(cssVar: string): string {
	const value = getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
	return value ? cssColorToHex(value) : "#888888";
}

// ---- Component ------------------------------------------------------------

interface Selection {
	node: GraphNode;
	trail: string[];
	anchorX: number;
	regionInk?: string;
}

/** Compact token display: 45231 → "45.2k"; absent → "—". */
function fmtTokens(n: number | undefined): string {
	if (n === undefined) return "—";
	if (n < 1000) return String(Math.round(n));
	if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
	return `${(n / 1_000_000).toFixed(2)}M`;
}

/** Relative time for run rows: "now", "12m", "3h", "2d". */
function timeAgo(startedAt: number): string {
	const mins = Math.round((Date.now() - startedAt) / 60_000);
	if (mins < 1) return "now";
	if (mins < 60) return `${mins}m`;
	const hours = Math.round(mins / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.round(hours / 24)}d`;
}

/** Run/stage cost at 3 decimals (pipeline pennies are real money at this
 *  scale); headline totals use 2. */
function fmtRunCost(dollars: number | null, providers: readonly string[] = []): string {
	const label = planCostLabel(dollars, providers, (value) => `$${value.toFixed(3)}`);
	return label === "—" ? "Kein Preis erfasst" : label;
}
function graphProviders(value: { subscriptionRuns?: number; subscriptionProviders?: string[] }): string[] {
	return value.subscriptionProviders ?? ((value.subscriptionRuns ?? 0) > 0 ? ["ChatGPT"] : []);
}
function graphUsageLabel(costs: Pick<GraphCostSummary, "stages">): string {
	const stages = [costs.stages.extraction, costs.stages.audit];
	const providers = [...new Set(stages.flatMap(graphProviders))];
	const priced = stages.some((stage) => stage.runs - stage.unpricedRuns - (stage.subscriptionRuns ?? 0) > 0);
	const dollars = displayCostTotals(costs).totalDollars;
	return planCostLabel(priced ? dollars : null, providers, (value) => `$${value.toFixed(2)}`);
}

/**
 * The cost figures the UI DISPLAYS (owner refinement round, 2026-09-24):
 * extraction + audit only. Cluster naming is dead — labels are session
 * titles / file names — so the core's naming fold (and its historical
 * spend) is deliberately not shown anywhere: the pill and the panel must
 * agree, and both read THIS, never GraphCostSummary.totalDollars.
 * (The core fold's naming stage was then culled outright — 2026-09-24 —
 * so the recent-runs list carries extraction runs only.)
 */
export function displayCostTotals(costs: Pick<GraphCostSummary, "stages">): {
	totalDollars: number;
	unpricedRuns: number;
} {
	// The two live stages (the spine came and went on one day,
	// 2026-09-30 — digest-aware extraction replaced it).
	return {
		totalDollars: costs.stages.extraction.dollars + costs.stages.audit.dollars,
		unpricedRuns: costs.stages.extraction.unpricedRuns + costs.stages.audit.unpricedRuns,
	};
}

/** One graph status control. Running files and recorded usage open in the same panel. */
export function GraphCostControl({ costs, runs = [] }: {
	costs: GraphCostSummary | null;
	runs?: readonly FeedExtraction[];
}) {
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const hasHistory = !!costs?.runs.length;
	const active = runs.length > 0;
	const popupLayer = usePopoverDismiss(rootRef, open && (active || hasHistory), () => setOpen(false), { layerRootRef: panelRef });
	if (!active && !hasHistory) return null;
	const usage = costs ? graphUsageLabel(costs) : "—";

	return (
		<div ref={rootRef} className="relative max-w-full">
			<button
				type="button"
				aria-expanded={open}
				aria-label={active ? undefined : "Auswertungsverlauf und Kosten anzeigen"}
				onClick={() => setOpen(o => !o)}
				className={active
					? "flex max-w-full items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 font-sans text-xs text-foreground shadow-sm hover:bg-accent focus-visible:outline focus-visible:outline-ring"
					: "rounded-md px-2 py-1 font-sans text-xs tabular-nums text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-ring"}
			>
				{active ? <>
					<Loader2Icon aria-hidden="true" className="size-3.5 shrink-0 text-primary motion-safe:animate-spin" />
					<span className="font-medium" aria-live="polite">
						{runs.length === 1 ? "1 Auswertung läuft" : `${runs.length} Auswertungen laufen`}
					</span>
					<ChevronRightIcon aria-hidden="true" className={`size-3.5 shrink-0 text-muted-foreground ${open ? "rotate-90" : ""}`} />
				</> : usage === "—" ? "Auswertungsverlauf" : usage}
			</button>
			{open && (
				<div ref={panelRef} style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }}
					className="absolute right-0 top-full mt-2 max-h-[60vh] w-80 max-w-[calc(100vw-1.5rem)] overflow-y-auto overscroll-contain rounded-xl border bg-card p-3 font-sans text-xs shadow-lg">
					{active && <section>
						<h3 className="font-semibold text-foreground">Laufende Auswertungen</h3>
						<ul className="mt-2 grid gap-2">
							{runs.map(run => <li key={run.id} className="grid gap-0.5">
								<span className="truncate text-sm font-medium text-foreground" title={run.title}>{run.title}</span>
								<span className="text-muted-foreground">{extractionPhaseLabel(run.phase)}</span>
							</li>)}
						</ul>
					</section>}
					{costs && hasHistory && <div className={active ? "mt-3 border-t pt-3" : undefined}>
						<GraphCostPanel costs={costs} />
					</div>}
				</div>
			)}
		</div>
	);
}

/**
 * The cost control's expanded panel: stage totals (extraction / audit —
 * dollars headline, tokens secondary) + the recent-runs list.
 * Presentational: the fold happens server-side (core/cost-summary.ts);
 * dollars are inferred read-time, never stored. Cluster naming is GONE
 * from the panel (owner refinement round, 2026-09-24): labels are session
 * titles / file names now, the namer is dead, and its historical spend is
 * not tracked anymore — the headline sums the displayed stages only and
 * naming-kind runs never reach the list.
 */
function GraphCostPanel({ costs }: { costs: GraphCostSummary }) {
	const stageRows: [string, GraphCostSummary["stages"]["extraction"]][] = [
		["Extraktion", costs.stages.extraction],
		["Prüfung", costs.stages.audit],
	];
	// The displayed figures come from displayCostTotals (naming excluded —
	// the pill and this panel must agree).
	const { unpricedRuns } = displayCostTotals(costs);
	const usage = graphUsageLabel(costs);
	return (
		<div>
			<div className="mb-2 flex items-baseline justify-between">
				<span className="font-semibold text-foreground">
					Auswertungskosten
				</span>
				<span className="text-foreground tabular-nums">
					{usage === "—" ? null : usage}
					{unpricedRuns > 0 && (
						<span className="text-muted-foreground">{usage !== "—" && " · "}{unpricedRuns} ohne Preis</span>
					)}
				</span>
			</div>
			<div className="flex flex-col gap-1">
				{stageRows.map(([label, stage]) => (
					<div key={label} className="flex items-baseline justify-between gap-2 text-[11px]">
						<span className="shrink-0 text-muted-foreground">{label}</span>
						<span className="min-w-0 text-right tabular-nums">
							{fmtRunCost(stage.runs - stage.unpricedRuns - (stage.subscriptionRuns ?? 0) <= 0 ? null : stage.dollars, graphProviders(stage))}
							{stage.unpricedRuns > 0 && (stage.runs - stage.unpricedRuns - (stage.subscriptionRuns ?? 0) > 0 || (stage.subscriptionRuns ?? 0) > 0) && (
								<span className="text-muted-foreground"> +{stage.unpricedRuns} ohne Preis</span>
							)}
							<span className="text-muted-foreground">
								{" "}
								· {fmtTokens(stage.tokens.inputTokens)} Eingabe / {fmtTokens(stage.tokens.outputTokens)} Ausgabe
							</span>
						</span>
					</div>
				))}
			</div>
			<div className="mt-2 flex flex-col gap-0.5 border-t pt-2">
				{costs.runs.map((run) => (
						<div key={run.startedAt} className="flex items-baseline justify-between gap-2 text-[11px]">
							<span className="min-w-0 flex-1 truncate text-muted-foreground">
								<span className="text-foreground/70">{timeAgo(run.startedAt)}</span>{" "}
								{run.title}
								{run.merged && (
									<span className="text-muted-foreground">
										{" "}
										+{run.merged.nodes}n
									</span>
								)}
							</span>
							<span className="shrink-0 tabular-nums">{fmtRunCost(run.dollars, graphProviders(run))}{run.dollars === null && run.subscriptionRuns === 1 ? " +1 ohne Preis" : ""}</span>
						</div>
					))}
			</div>
		</div>
	);
}

export function GraphChromeRow({
	isEmpty,
	nodes,
	clusters,
	query,
	onQuery,
	noMatch,
	importing,
	searchInputRef,
	onImportFiles,
	onOpenChains,
	onFit,
	level,
	hasDetails,
	onZoom,
	onRearrange,
}: {
	onRearrange?: () => void;
	isEmpty: boolean;
	onFit?: () => void;
	level?: number;
	hasDetails?: boolean;
	onZoom?: (level: number) => void;
	nodes?: GraphNode[];
	clusters?: GraphSnapshot["clusters"];
	query: string;
	onQuery: (v: string) => void;
	/** The search panel's "No matching nodes." note (computed by the
	 *  wrapper — it owns visibleIds + the snapshot). */
	noMatch: boolean;
	importing: boolean;
	searchInputRef: React.RefObject<HTMLInputElement | null>;
	onImportFiles: ReturnType<typeof useNotesImport>["onImportFiles"];
	/** Opens the chain table overlay (the chains-overlay plan,
	 *  2026-09-29). */
	onOpenChains: () => void;
}) {
	return (
		<>
			{!isEmpty && (
				<div className="graph-chrome-fade-in w-56 min-w-0 shrink rounded-xl border bg-card/85 px-1 py-[3px] shadow-lg backdrop-blur">
					<Hint
						// ⌘F focuses node search (surface-scoped registry action).
						label="Knoten, Themen und Quellen suchen"
						action="find"
						side="bottom"
					>
					<div className="relative">
						<SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
						<input
							ref={searchInputRef}
							value={query}
							onChange={(e) => onQuery(e.target.value)}
							placeholder="Knoten und Themen…"
							aria-label="Knoten, Themen und Quellen suchen"
							spellCheck={false}
							className="h-7 w-full rounded-lg border bg-background pl-8 text-xs outline-none placeholder:text-muted-foreground focus:border-ring"
						/>
					</div>
					</Hint>
					{noMatch && (
						<div className="px-1.5 pt-1 text-[11px] text-muted-foreground">Keine passenden Knoten.</div>
					)}
				</div>
			)}
			<div className="graph-chrome-fade-in flex shrink-0 items-center rounded-xl border bg-card/85 px-1 py-[3px] shadow-lg backdrop-blur">
				{!isEmpty && onZoom && <div role="group" aria-label="Kartenzoom" className="flex items-center border-r pr-1 @max-[62rem]/graph:hidden">
					{["Fächer", "Hauptthemen", "Wissensknoten", ...(hasDetails ? ["Details"] : [])].map((label, index) => (
						<button key={label} type="button" aria-pressed={(hasDetails ? level : Math.min(level ?? 0, 2)) === index} onClick={() => onZoom(index)}
							className="h-7 rounded-lg px-2 text-xs text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground">
							{label}
						</button>
					))}
				</div>}
				{!isEmpty && onFit && <Hint label="Gesamten Graphen anzeigen" side="bottom">
					<button type="button" aria-label="Gesamten Graphen anzeigen" onClick={onFit}
						className="flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent">
						<MaximizeIcon className="size-3.5" />
					</button>
				</Hint>}
				<Hint label="Alle Herleitungen" side="bottom">
					<button type="button" onClick={onOpenChains} data-testid="open-chain-table" aria-label="Herleitungen"
						className="flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent">
						<ListTreeIcon className="size-3.5" />
						<span className="@max-[37rem]/graph:sr-only">Herleitungen</span>
					</button>
				</Hint>
				{nodes && nodes.length > 0 && <GraphReviewControl nodes={nodes} clusters={clusters ?? []} onRearrange={onRearrange} />}
			</div>
			{/* Import notes — its own container (36px, header band); ALWAYS
			    rendered (the empty-graph ruling above — the entry point). */}
			<NotesImportControl importing={importing} onImportFiles={onImportFiles} />
		</>
	);
}

/** The detail card's name and statement, as a pure seam for render pins
 *  (the GraphChromeRow pattern). Both are extractor tool arguments, so
 *  they render through ToolContentResponse like other tool content: math
 *  and Markdown, never streamed. `.lh-prose` sets the chat font and size
 *  in unlayered CSS that beats Tailwind's type utilities — the variable
 *  overrides are what keep the card's own type. */
const NODE_CARD_TYPE =
	"[&_[data-streamdown=inline-code]]:[font-size:inherit] [&_[data-streamdown=inline-code]]:[color:inherit] " +
	"[&_:is(.lh-nobreak,:not(.katex-display,.lh-nobreak)>.katex)]:inline-block " +
	"[&_:is(.lh-nobreak,:not(.katex-display,.lh-nobreak)>.katex)]:max-w-full " +
	"[&_.katex]:[overflow-wrap:normal]";
/** The empty graph keeps the first action clear without zero-valued statistics. */
export function GraphEmptyState() {
	return (
		<div className="flex h-full w-full items-center justify-center px-4">
			<div className="flex flex-col items-center gap-3 text-center text-muted-foreground">
				<BrandWordmark />
				<div className="text-lg font-medium text-foreground">Wissensgraph</div>
				<div className="max-w-sm text-sm">
					<p>Starte eine Sitzung, um mit dem Lernen zu beginnen.</p>
					<p className="mt-1 text-xs">Hänge Unterlagen über die Büroklammer an oder ziehe sie hierher.</p>
				</div>
			</div>
		</div>
	);
}

export function NodeCardText({ name, statement }: Pick<GraphNode, "name" | "statement">) {
	return (
		<>
			<div role="heading" aria-level={2} className="min-w-0 overflow-x-auto text-balance [overflow-wrap:anywhere]">
				<ToolContentResponse
					mode="static"
					plugins={graphNodeMathPlugins}
					className={`${NODE_CARD_TYPE} font-semibold [--font-prose:var(--font-ui)] [--lh-prose-size:var(--text-lg)] [--lh-prose-leading:1.3]`}
				>
					{name}
				</ToolContentResponse>
			</div>
			{statement.trim() && <ToolContentResponse
				mode="static"
				plugins={graphNodeMathPlugins}
				className={`${NODE_CARD_TYPE} mt-2 overflow-x-auto [overflow-wrap:anywhere] [--lh-prose-size:var(--text-sm)] [--lh-prose-leading:1.6]`}
			>
				{statement}
			</ToolContentResponse>}
		</>
	);
}

const RELATION_LABELS = {
	"Detail von": ["Detail von", "Details"],
	"Inhalt von": ["Inhalt von", "Im Überblick"],
} as const;

export function NodeCardDetails({ node, sourceIds, snapshot, visible, onSelect, onBack, onClose }: {
	node: GraphNode;
	sourceIds: readonly string[];
	snapshot: GraphSnapshot;
	visible: ReadonlySet<string>;
	onSelect: (id: string) => void;
	onBack?: () => void;
	onClose: () => void;
}) {
	const nodes = new Map(snapshot.propositions.map(p => [p.id, p]));
	const { membership } = useMemo(() => graphHierarchy(snapshot.clusters), [snapshot.clusters]);
	function headings(id: string) {
		return (membership.get(id) ?? []).map(path => ({
			subject: path.find(c => c.data.kind === "subject")?.data.label,
			topic: path.find(c => c.data.labelDepth === 1)?.data.label,
		}));
	}
	function target(id: string, reason?: string, inferred?: boolean) {
		const name = nodes.get(id)?.name ?? id;
		const available = visible.has(id) && nodes.has(id);
		const content = <>
			<span className="block text-xs leading-snug text-foreground/70">
				{headings(id).map(h => h.subject).filter(Boolean).join(" · ") || "Ohne Fach"}
				{!available && " · Ausgeblendet"}
			</span>
			<span className="mt-0.5 flex items-center justify-between gap-2 font-medium leading-snug">
				{name}
				{available && <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />}
			</span>
			{reason && <span className="mt-1 block text-xs leading-relaxed text-foreground/80">{reason}</span>}
			{inferred && <span className="mt-1 block text-xs italic text-foreground/70">Aus Aussagen erschlossen</span>}
		</>;
		return available ? (
			<button type="button" onClick={() => onSelect(id)}
				className="group block w-full rounded-md px-2 py-2 text-left hover:bg-accent focus-visible:outline focus-visible:outline-ring">
				{content}
			</button>
		) : <div className="px-2 py-2">{content}</div>;
	}

	const groups = new Map<string, Map<string, React.ReactNode>>([
		["Baut auf", new Map()],
		["Grundlage für", new Map()],
		["Verwandt mit", new Map()],
	]);
	function add(group: string, id: string, row: React.ReactNode) {
		if (!groups.has(group)) groups.set(group, new Map());
		groups.get(group)!.set(id, row);
	}
	const { units, evidence } = learningConnections(snapshot.edges, snapshot.chains.map(c => ({
		sources: c.premises, target: c.conclusion, visible: true,
	})));
	function neighbour(label: string, id: string, others: string[]) {
		const rows = groups.get(label)!;
		const facts = evidence(node.id, id);
		const reasons = [...new Set(facts.map(f => f.reason).filter(Boolean))].join(" ");
		const entry = rows.get(id) ?? target(id, reasons, facts.length > 0 && facts.every(f => f.inferred));
		if (!others.length) return add(label, id, entry);
		add(label, id, <>
			{entry}
			<p className="px-2 pb-1 text-xs text-muted-foreground">
				Zusammen mit {others.map(i => nodes.get(i)?.name ?? i).join(", ")}
			</p>
		</>);
	}
	for (const { sources, target: conclusion, related } of units) {
		if (conclusion === node.id) {
			for (const id of sources) neighbour(related ? "Verwandt mit" : "Baut auf", id, sources.filter(i => i !== id));
		} else if (sources.includes(node.id)) {
			neighbour(related ? "Verwandt mit" : "Grundlage für", conclusion, sources.filter(i => i !== node.id));
		}
	}
	for (const { from, to, relation, reason, inferred } of snapshot.edges) {
		if (relation !== "Detail von" && relation !== "Inhalt von") continue;
		if (from !== node.id && to !== node.id || relation === "Inhalt von" && to === node.id) continue;
		const outgoing = from === node.id;
		const id = outgoing ? to : from;
		add(RELATION_LABELS[relation][outgoing ? 0 : 1], id, target(id, reason, inferred));
	}

	return (
		<>
			<div className="flex max-h-32 shrink-0 items-center gap-2 border-b px-4 py-2 font-sans text-xs">
				{onBack && <button type="button" onClick={onBack} aria-label="Zurück zum vorherigen Knoten"
					className="-ml-2 grid size-8 shrink-0 place-items-center rounded-md hover:bg-accent focus-visible:outline focus-visible:outline-ring">
					<ArrowLeftIcon aria-hidden="true" className="size-4" />
				</button>}
				<div className="max-h-28 min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere]">
					{headings(node.id).map(({ subject, topic }, i) => <span className="block" key={i}>
						<span className="font-semibold">{subject ?? "Ohne Fach"}</span>
						{topic && <span className="text-foreground/70"> › {topic}</span>}
					</span>)}
					{!membership.has(node.id) && "Ohne Fach"}
				</div>
				<button type="button" aria-label="Knotenansicht schliessen" onClick={onClose}
					className="-mr-2 grid size-8 shrink-0 place-items-center rounded-md text-foreground/70 hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-ring">
					<XIcon aria-hidden="true" className="size-4" />
				</button>
			</div>
			<div className="min-h-0 overflow-y-auto overscroll-contain p-4">
				<NodeCardText name={node.name} statement={node.statement} />
				{snapshot.edges.map(({ from, to, relation }) => {
					const item = relation === "Inhalt von" && to === node.id && nodes.get(from);
					return item && <div key={from} className="mt-4 border-t pt-4">
						<NodeCardText name={item.name} statement={item.statement} />
					</div>;
				})}
				{!!node.mergedIds?.length && <p className="mt-2 text-xs text-muted-foreground">{node.mergedIds.length + 1} Knoten zusammengeführt</p>}
				{[...groups.values()].some(rows => rows.size > 0) && (
					<div className="mt-4 grid gap-3 border-t pt-4 font-sans">
						{[...groups].filter(([, rows]) => rows.size > 0).map(([label, rows]) => {
							const items = [...rows].map(([key, row]) => <li key={key}>{row}</li>);
							return <section key={label} className="text-sm [overflow-wrap:anywhere]">
								<h3 className="font-semibold leading-snug">{label}</h3>
								<ul className="-mx-2 mt-0.5 divide-y divide-border/60">{items.slice(0, 3)}</ul>
								{items.length > 3 && <details className="mt-1">
									<summary className="w-fit cursor-pointer text-xs text-muted-foreground hover:text-foreground">{items.length - 3} weitere</summary>
									<ul className="-mx-2 mt-0.5 divide-y divide-border/60">{items.slice(3)}</ul>
								</details>}
							</section>;
						})}
					</div>
				)}
				{sourceIds.length > 0 && <details className="group -mb-1 mt-3 border-t pt-2 font-sans">
					<summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded py-1.5 text-xs text-foreground/75 hover:text-foreground focus-visible:outline focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
						<ChevronRightIcon aria-hidden="true" className="size-3.5 group-open:rotate-90" />
						{sourceIds.length} {sourceIds.length === 1 ? "Quelle" : "Quellen"}
					</summary>
					<ul className="mt-1.5 grid gap-0.5 pl-2">
						{sourceIds.map(sourceId => {
							const path = snapshot.fileSources?.[sourceId];
							return <li key={sourceId}>
								{path !== undefined ? (
									<div title={path} className="flex items-start gap-2 py-1 text-sm text-muted-foreground">
										<FileTextIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
										<span className="min-w-0 [overflow-wrap:anywhere]">{filePathLabel(path)}</span>
									</div>
								) : (
									<Link href={propositionSessionHref(node, sourceId)} scroll={false}
										className="-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-accent focus-visible:outline focus-visible:outline-ring">
										<MessageSquareIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
										<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{snapshot.sessions[sourceId] ?? sourceId}</span>
										<ArrowUpRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
									</Link>
								)}
							</li>;
						})}
					</ul>
				</details>}
			</div>
		</>
	);
}

function NodeCard({ selection, snapshot, onLayout, visible, onSelect, onBack, onClose }: {
	selection: Selection;
	snapshot: GraphSnapshot;
	onLayout: (left: number, anchorX: number) => void;
	visible: ReadonlySet<string>;
	onSelect: (id: string) => void;
	onBack?: () => void;
	onClose: () => void;
}) {
	const cardRef = useRef<HTMLDivElement>(null);
	const placed = useRef(false);
	const present = useIsPresent();
	const reducedMotion = useReducedMotion();
	const { anchorX, regionInk } = selection;
	useLayoutEffect(() => {
		const card = cardRef.current;
		if (!card || placed.current) return;
		placed.current = true;
		card.focus({ preventScroll: true });
		onLayout(card.offsetLeft, anchorX);
	}, [anchorX, onLayout]);

	const ink = regionInk ?? "var(--primary)";

	return (
		<motion.div
			ref={cardRef}
			role="region"
			aria-label={selection.node.name}
			tabIndex={-1}
			onKeyDown={event => {
				if (event.key === "Escape" && !event.defaultPrevented) {
					event.stopPropagation();
					onClose();
				}
			}}
			inert={!present}
			initial={reducedMotion ? false : { opacity: 0 }}
			animate={{ opacity: 1 }}
			exit={{ opacity: 0, transition: { duration: reducedMotion ? 0 : 0.1 } }}
			transition={{ duration: reducedMotion ? 0 : 0.16, ease: "easeOut" }}
			style={{
				borderColor: `color-mix(in srgb, ${ink} 32%, var(--border))`,
			}}
			className="lh-no-drag absolute right-3 top-24 z-[9] flex max-h-[calc(100%-7rem)] w-[26rem] max-w-[min(calc(100%-4rem),max(20rem,48%))] flex-col overflow-hidden rounded-xl border bg-card text-left text-card-foreground shadow-xl"
		>
			<NodeCardDetails node={selection.node} sourceIds={snapshot.nodeSessions[selection.node.id] ?? []} snapshot={snapshot}
				visible={visible} onSelect={onSelect} onBack={onBack} onClose={onClose} />
		</motion.div>
	);
}

export function GraphView({
	chainSelectOpen = false,
	practiceSelection,
	onPracticeSelectionChange,
	onChainSelectClose,
	folderFilterSlot,
}: {
	/** Where the folder filter control portals: the home header's top-left
	 *  chrome, after the sidebar toggle. Absent → no folder filter control. */
	folderFilterSlot?: HTMLElement | null;
	/** PRACTICE SELECT (owner vision, 2026-10-04): the LIFTED, persistent
	 *  pick set — every check/clear in the chain table (however opened)
	 *  reports the full node list up immediately; the composer-side chip
	 *  reflects it live. chainSelectOpen still drives the picker mode
	 *  (Done instead of Delete). */
	chainSelectOpen?: boolean;
	practiceSelection?: ReadonlySet<string>;
	onPracticeSelectionChange?: (nodes: { id: string; name: string; statement: string }[]) => void;
	onChainSelectClose?: () => void;
}) {
	const interactions = useInteractionLayers();
	const canvasRef = useRef<HTMLDivElement | null>(null);
	const [level, setLevel] = useState(0);
	const [mapError, setMapError] = useState(false);
	const { resolvedMode, colors } = useAppearance();
	const [snapshot, setSnapshot] = useState<GraphSnapshot | null>(null);
	// Until the first successful /api/graph answer, the graph is unknown, not empty.
	const [loadFailed, setLoadFailed] = useState(false);
	const [selected, setSelected] = useState<Selection | null>(null);
	// The latest snapshot for the renderer's click callbacks (they are
	// constructed once, so they read through this ref, never a closure).
	const snapshotRef = useRef<GraphSnapshot | null>(null);
	snapshotRef.current = snapshot;

	// Search panel state: the query text + the settings section toggle.
	const [query, setQuery] = useState("");
	// Surface-scoped Find: the chains overlay owns it while open.
	const searchInputRef = useRef<HTMLInputElement>(null);
	const { settings = DEFAULT_RENDER_SETTINGS } = useGraphDisplay();
	const rendererRef = useRef<GraphCanvasRenderer | null>(null);
	const placeInspector = useCallback((left: number, anchorX: number) => {
		rendererRef.current?.placeInspector(left, anchorX);
	}, []);

	// FOLDER FILTER (approved plan): view only. The shared organization's
	// placements map sources to folders; a proposition shows when ANY of its
	// surviving sources sits in a ticked folder (subfolders included when
	// ticked). Search and folder filter both apply.
	const { directory: sourceDirectoryState } = useSourceDirectory(true);
	const organization = sourceDirectoryState?.organization;
	const { selected: folderSelection, setSelected: setFolderSelection } = useGraphFolderSelection(organization);
	const listedFolders = useMemo(() => {
		if (!organization || !snapshot) return new Set<string>();
		const sources = new Set<string>();
		for (const node of snapshot.propositions) for (const id of snapshot.nodeSessions[node.id] ?? []) sources.add(id);
		return graphFolderIds(organization, sources);
	}, [organization, snapshot]);
	const folderVisibleIds = useMemo(() => !organization || !snapshot ? null : graphFolderVisibleIds({
		organization,
		selected: folderSelection,
		listed: listedFolders,
		propositionIds: snapshot.propositions.map((node) => node.id),
		nodeSources: snapshot.nodeSessions,
		impLinks: snapshot.impLinks,
	}), [organization, snapshot, folderSelection, listedFolders]);
	const filtering = query.trim() !== "" || folderVisibleIds !== null;
	const [labelTick, setLabelTick] = useState(0);
	// The id set that survives the current search AND folder filter —
	// consumed by the visibility feed and the "no matches" hint.
	const visibleIds = useMemo(() => snapshot ? graphVisibleIds(snapshot, query, folderVisibleIds, organization?.placements) : new Set<string>(),
		[snapshot, query, folderVisibleIds, organization, labelTick]);

	// Fetch the derived graph. Re-runs when a background pipeline run
	// finishes (refreshTick) — its merges just landed in the ledger.
	const [refreshTick, setRefreshTick] = useState(0);
	const animateReview = useRef(false);
	// The chain table overlay (chains-overlay plan, 2026-09-29) —
	// component-local: a browsing surface, not graph state.
	const [chainsOpen, setChainsOpen] = useState(false);
	useEffect(() => {
		if (chainsOpen) return;
		const onFind = () => { if (isInteractionScopeEligible(searchInputRef.current, interactions)) searchInputRef.current?.focus(); };
		window.addEventListener("lh:kbd-find", onFind);
		return () => window.removeEventListener("lh:kbd-find", onFind);
	}, [chainsOpen, interactions]);
	// PRACTICE SELECT (2026-10-04): the parent's chip drives the select
	// mode; closing (either the picker's confirm or its X) reports back so
	// the chip's open state and the table's never disagree.
	useEffect(() => {
		if (chainSelectOpen) setChainsOpen(true);
	}, [chainSelectOpen]);
	useEffect(() => {
		let cancelled = false;
		fetch("/api/graph")
			.then((res) => {
				if (!res.ok) throw new Error(`Graph konnte nicht geladen werden (${res.status})`);
				return res.json() as Promise<GraphSnapshot>;
			})
			.then((data) => {
				if (!cancelled) { setSnapshot(data); setLoadFailed(false); }
			})
			.catch((err) => {
				console.error("[graph] fetch failed:", err);
				if (!cancelled) setLoadFailed(true);
			});
		return () => {
			cancelled = true;
		};
	}, [refreshTick]);

	// Notes import (the format-agnostic front door): file picker → POST
	// /api/graph/import; the runs surface in the status chips below, and the
	// graph refetches when they finish (the runs-empty transition).
	// The dock's start-site nudge (accuracy wave, 2026-09-19): the import
	// POST awaits the WHOLE pipeline server-side, so the run registers long
	// before the response — nudge at click and again at +600ms to catch the
	// start; from its first setPhase the run announces itself on the events
	// channel (S5), and the dock rides those announcements thereafter.
	const refreshActivity = useActivity().refresh;
	const notesImport = useNotesImport({
		onStart: () => {
			refreshActivity();
			setTimeout(() => refreshActivity(), 600);
		},
	});
	const { importing, onImportFiles } = notesImport;

	// Background pipeline status: read /api/graph/status; whenever a run
	// LEAVES the feed (finished / aborted / failed), refetch the graph.
	// A run only leaves the registry after its merge + settle + usage
	// persist complete, so disappearance ⇒ the graph change is already on
	// disk. The old some→none transition batched PARALLEL runs into one
	// reveal (owner 2026-09-28): with serialized audits, the first run's
	// merge is its own graph change and must surface immediately, not wait
	// for the whole feed to drain. A redundant fetch on aborted runs is
	// free — the same doctrine as the deletion-refresh path below.
	// Tracked by ROW id (the registry JOB key — source id, or "src#i" for
	// chunk jobs), NOT chatId: chatId-scoping re-batched per-chunk jobs
	// into one end-of-import reveal (the exact bug this rule exists to
	// prevent — a chunk's row leaving IS its merge landing).
	const [pipelineRuns, setPipelineRuns] = useState<FeedExtraction[]>([]);
	const rowIdsRef = useRef<Set<string>>(new Set());
	const readPipelineStatus = useCallback(() => {
		fetch("/api/graph/status")
			.then((res) => res.json() as Promise<{ runs: typeof pipelineRuns }>)
			.then(({ runs }) => {
				setPipelineRuns(runs);
				const ids = new Set(runs.map((r) => r.id));
				if ([...rowIdsRef.current].some((id) => !ids.has(id))) setRefreshTick((t) => t + 1);
				rowIdsRef.current = ids;
			})
			.catch(() => {}); // status is cosmetic — never surface read errors
	}, []);
	// PUSH (S7, 2026-10-02): the standing 2s poll is RETIRED — the
	// extraction registry announces every phase transition and every
	// finish (activity-changed), so each read lands exactly when truth
	// moved. The per-chunk reveal semantics are PRESERVED event-for-event:
	// setPhase + finishExtraction fire per part, so a chunk's row leaving
	// is still its own, immediately-visible merge landing. Debounced (the
	// S4 law); resync heals a reconnect that ate events.
	const statusDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useServerEvent("activity-changed", () => {
		if (statusDebounceRef.current) clearTimeout(statusDebounceRef.current);
		statusDebounceRef.current = setTimeout(() => {
			statusDebounceRef.current = undefined;
			readPipelineStatus();
		}, 250);
	});
	useServerEvent("sources-changed", () => {
		if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_LH_GRAPH_PREVIEW === "1") setRefreshTick(t => t + 1);
	});
	useServerResync(() => readPipelineStatus());
	useEffect(() => {
		readPipelineStatus();
		return () => {
			if (statusDebounceRef.current) clearTimeout(statusDebounceRef.current);
		};
	}, [readPipelineStatus]);

	// Graph pipeline costs (2026-09 cost metrics wave): the cumulative fold
	// of the usage channels (chat + notes extraction runs; the dead namer's
	// channel is not displayed anymore, owner 2026-09-24)
	// behind the bottom-left cost pill. Fetched once on mount and refetched
	// when a pipeline run finishes (running -> none) so fresh spend lands
	// without a manual reload. Best-effort: a fetch failure never blocks
	// the view — the pill just stays on its last numbers.
	const [costs, setCosts] = useState<GraphCostSummary | null>(null);
	const refreshCosts = useCallback(() => {
		fetch("/api/graph/costs")
			.then((res) => res.json() as Promise<GraphCostSummary>)
			.then(setCosts)
			.catch(() => {});
	}, []);
	useEffect(() => {
		refreshCosts();
	}, [refreshCosts]);
	// The same disappearance rule as the snapshot refresh (owner
	// 2026-09-28): usage persists per JOB (per-chunk jobs), so costs refresh
	// per job row — not only when the whole feed drains.
	const prevRunIds = useRef(new Set<string>());
	useEffect(() => {
		const gone = [...prevRunIds.current].some((id) => !pipelineRuns.some((r) => r.id === id));
		if (gone && prevRunIds.current.size > 0) refreshCosts();
		prevRunIds.current = new Set(pipelineRuns.map((r) => r.id));
	}, [pipelineRuns, refreshCosts]);

	/* Deletion refresh (wave 6 chunk A): the DELETE /api/chats/:id response
	   carries the new graphRevision, and the sidebar (which owns the delete
	   flow) announces it as lh:graph-revision. The status poll above can't
	   see a deletion — no pipeline run ever disappears from the feed for
	   it — so this event is the one seam. Refetch the snapshot and the
	   costs on every announcement: deletions are rare, a redundant fetch
	   is free. */
	useEffect(() => {
		const onRevision = (event: Event) => {
			if ((event as CustomEvent).detail?.review) {
				animateReview.current = true;
				setSelected(null);
			}
			setRefreshTick((t) => t + 1);
			refreshCosts();
		};
		window.addEventListener("lh:graph-revision", onRevision);
		return () => window.removeEventListener("lh:graph-revision", onRevision);
	}, [refreshCosts]);

	// Refresh source search and open details without replacing the snapshot.
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id?: string; title?: string }>).detail ?? {};
			if (typeof id !== "string" || typeof title !== "string" || id === "" || title === "") return;
			const snap = snapshotRef.current;
			if (!snap) return;
			renameSourcePatch(snap, e.type === "lh:chat-renamed" ? "chat" : "file", id, title);
			setLabelTick((t) => t + 1);
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		window.addEventListener("lh:source-renamed", onRenamed);
		return () => { window.removeEventListener("lh:chat-renamed", onRenamed); window.removeEventListener("lh:source-renamed", onRenamed); };
	}, []);

	// The node context menu (node interlude): right-click a node → Delete.
	// The anchor is a zero-size div positioned at the pointer inside the
	// canvas container — MenuShell's placement machine measures it like
	// any element. Camera moves close the menu (it would float stale);
	// the dismissal contract is the sidebar's (wave 6).
	const [ctxNode, setCtxNode] = useState<{ id: string; x: number; y: number } | null>(null);
	const ctxAnchorRef = useRef<HTMLDivElement | null>(null);
	const [deletingNode, setDeletingNode] = useState<GraphNode | null>(null);
	useEffect(() => {
		if (ctxNode === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="node-context-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (ctxAnchorRef.current?.contains(target)) return;
			setCtxNode(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [ctxNode, interactions]);

	const isEmpty = snapshot === null || snapshot.nodes.length === 0;
	const loading = snapshot === null && !loadFailed;
	useEffect(() => {
		if (isEmpty) return;
		const canvas = canvasRef.current;
		if (!canvas) return;
		// Persisted camera (2026-09-15): the graph reopens exactly where the
		// user left it — zoom AND pan, in localStorage (per-device view
		// state, deliberately NOT the server settings ledger). Absent or
		// corrupt → undefined → the renderer fits on first open, ever.
		let initialCamera: { k: number; x: number; y: number } | null = null;
		try {
			const stored = localStorage.getItem(CAMERA_STORAGE_KEY);
			if (stored) {
				const parsed = JSON.parse(stored) as { k?: unknown; x?: unknown; y?: unknown };
				if (
					typeof parsed.k === "number" && Number.isFinite(parsed.k) && parsed.k > 0 &&
					typeof parsed.x === "number" && Number.isFinite(parsed.x) &&
					typeof parsed.y === "number" && Number.isFinite(parsed.y)
				)
					initialCamera = { k: parsed.k, x: parsed.x, y: parsed.y };
			}
		} catch {
			// Corrupt entry → treat as absent; the renderer fits.
		}
		// Debounced camera writes: a pan emits hundreds of transforms per
		// second; one trailing write per quiet spell is plenty.
		let cameraTimer: ReturnType<typeof setTimeout> | null = null;
		let lastCamera: { k: number; x: number; y: number } | null = null;
		const persistCamera = (t: { k: number; x: number; y: number }) => {
			lastCamera = t;
			if (cameraTimer) clearTimeout(cameraTimer);
			cameraTimer = setTimeout(() => {
				cameraTimer = null;
				try {
					localStorage.setItem(CAMERA_STORAGE_KEY, JSON.stringify(t));
				} catch {
					// Storage full/blocked: camera persistence is best-effort.
				}
			}, 250);
		};
		const renderer = new GraphCanvasRenderer(
			canvas,
			{
				onSelect: (nodeId, anchorX, regionInk) => {
					const snap = snapshotRef.current;
					const node = snap?.nodes.find((n) => n.id === nodeId);
					if (!snap || !node) return;
					setSelected({
						node,
						trail: [],
						anchorX, regionInk,
					});
				},
				onStageClick: () => { setSelected(null); setCtxNode(null); },
				onLevel: setLevel,
				// Right-click → the node context menu (node interlude). Null
				// (empty stage) closes a stale menu; a pick opens one anchored
				// at the pointer. The name comes from the snapshot — what the
				// canvas shows is what the menu and dialog speak.
				onContext: (nodeId, pos) => {
					if (nodeId === null) {
						setCtxNode(null);
						return;
					}
					const node = snapshotRef.current?.nodes.find((n) => n.id === nodeId);
					if (!node) return;
					setCtxNode({ id: node.id, x: pos.x, y: pos.y });
				},
				// Clear selection and the context menu on deliberate camera moves.
				onCameraMove: (t) => {
					setSelected(null);
					setCtxNode(null);
					persistCamera(t);
				},
				onError: error => {
					console.error("[graph] map rendering failed", error);
					setMapError(true);
				},
				onCommit: (positions) => {
					void fetch("/api/graph/positions", {
						method: "PUT",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(positions),
					}).then(response => {
						if (!response.ok) throw new Error(response.statusText);
					}).catch((err) => console.error("[graph] positions commit failed", err));
				},
			},
			initialCamera,
		);
		rendererRef.current = renderer;
		return () => {
			rendererRef.current = null;
			// Flush a pending camera write so an unmount <250ms after a
			// move still persists the user's last standpoint.
			if (cameraTimer && lastCamera) {
				clearTimeout(cameraTimer);
				cameraTimer = null;
				try {
					localStorage.setItem(CAMERA_STORAGE_KEY, JSON.stringify(lastCamera));
				} catch {
					// best-effort
				}
			}
			renderer.destroy();
		};
	}, [isEmpty]);

	const deferredSettings = useDeferredValue(settings);
	const filter = useDeferredValue(filtering ? visibleIds : null);
	useEffect(() => {
		const renderer = rendererRef.current;
		if (!renderer || !snapshot || !snapshot.nodes.length) return;
		setMapError(false);
		renderer.setData({
			snapshot, settings: deferredSettings, visible: filter,
			colors: {
				background: tokenHex("--background"),
				node: tokenHex("--primary"),
				edge: tokenHex("--muted-foreground"),
				hoverText: tokenHex("--foreground"),
				clusterLightness: CLUSTER_LIGHTNESS[resolvedMode],
			},
			// Match the app typography (Geist via the body's stack).
			fontFamily: getComputedStyle(document.body).fontFamily,
		}, animateReview.current);
		animateReview.current = false;
	}, [snapshot, isEmpty, resolvedMode, colors, deferredSettings, filter]);

	useEffect(() => {
		rendererRef.current?.setSelected(selected?.node.id ?? null);
	}, [selected?.node.id, isEmpty]);

	useEffect(() => {
		// The open detail card cannot outlive its node's visibility.
		setSelected(sel => {
			if (!sel || !visibleIds.has(sel.node.id)) return null;
			const node = snapshot?.propositions.find(n => n.id === sel.node.id);
			return node ? { ...sel, node, trail: sel.trail.filter(id => visibleIds.has(id)) } : null;
		});
	}, [visibleIds, filtering, isEmpty, snapshot]);

	function followConnection(id: string, trail: string[]) {
		const node = snapshot?.propositions.find(n => n.id === id);
		if (!node || !visibleIds.has(id)) return;
		const placement = rendererRef.current?.selectNode(id);
		if (placement) setSelected({ node, trail, ...placement });
	}

	const folderFilter = folderFilterSlot && !isEmpty && organization ? createPortal(
		<GraphFolderFilterControl organization={organization} listed={listedFolders}
			selected={folderSelection} onChange={setFolderSelection} />,
		folderFilterSlot,
	) : null;

	return (
		<div className="@container/graph relative h-full w-full">
			{loading ? (
				// Not loaded yet: the empty-graph prompt would flash over a graph that has nodes.
				<div className="h-full w-full" aria-busy="true" />
			) : snapshot === null ? (
				<div className="flex h-full w-full items-center justify-center px-4 text-center text-sm text-muted-foreground" role="status">
					Wissensgraph konnte nicht geladen werden.
				</div>
			) : isEmpty ? (
				<GraphEmptyState />
			) : (
				<div className="relative h-full w-full">
					<div ref={canvasRef} data-knowledge-map="" className="relative h-full w-full touch-none overflow-hidden" />
					{mapError && <p role="status" className="absolute inset-x-0 top-1/2 text-center text-sm text-muted-foreground">
						Die Karte konnte nicht dargestellt werden. Deine Wissensdaten bleiben erhalten.
					</p>}
					{/* The context menu's anchor: a zero-size point at the
					    right-click position (canvas-relative == container-relative,
					    the canvas fills this div). */}
					{ctxNode !== null && (
						<div
							ref={ctxAnchorRef}
							style={{ position: "absolute", left: ctxNode.x, top: ctxNode.y, width: 0, height: 0 }}
						/>
					)}
				</div>
			)}

			{/* The node context menu (node interlude): Delete is its one action
			    (the same MenuShell discipline as the sidebar's session menu —
			    placement, focus, arrow cycling; the dismissal effect above owns
			    the contract). */}
			{ctxNode !== null && (
				<MenuShell
					anchorRef={ctxAnchorRef}
					onClose={() => { setCtxNode(null); return "closed"; }}
					testid="node-context-menu"
					preferredSide="down"
					menuClass="flex w-fit flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
				>
					<button title="Knoten vor dem Löschen prüfen"
						type="button"
						data-testid="ctx-node-delete"
						onClick={() => {
							setDeletingNode(snapshot?.propositions.find(n => n.id === ctxNode.id) ?? null);
							setCtxNode(null);
						}}
						className="flex items-center rounded-lg px-2.5 py-1.5 text-left text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
					>
						Löschen
					</button>
				</MenuShell>
			)}

			{/* The full-death confirm dialog (node interlude) — portaled to
			    body by the component itself, lives here for state locality. */}
			<DeleteNodeDialog
				nodes={deletingNode ? [deletingNode] : null}
				onClose={() => setDeletingNode(null)}
				onDeleted={(nodeIds, graphRevision) => {
					// Close the dialog; close the detail card if it pointed here
					// (the refetch would close it anyway, but the same frame
					// should not show a card for a node the user just killed).
					setDeletingNode(null);
					if (selected && nodeIds.includes(selected.node.id)) setSelected(null);
					// The wave-6 chain: every listener refetches on this. Clusters
					// shrink / unrender below the minimum on the server's read.
					window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision } }));
				}}
			/>



			<PluginGraphActions folderFilterVisible={folderFilter !== null} />

			{/* Legend + filters: search box and per-state toggle rows. */}
			{/* Top-right controls — separate floating containers (owner,
			    graph-view round 2). Row order (2026-09-17): search,
			    coverage, import, gear — coverage sits between search and
			    import; the gear keeps the corner. items-start (not center)
			    so the search container's no-match note can grow downward
			    without shifting its siblings — every control is 36px tall
			    (header band, 2026-09-20), top alignment pins the row.
			    Coverage renders even when the graph is EMPTY — an empty
			    graph with unextracted sessions is exactly when it matters
			    (extract → the graph gains nodes).
			    lh-no-drag (2026-09-17): home.tsx's floating drag strip
			    underlays this row — Electron's drag mask ignores z-index,
			    so without an explicit carve-out the controls were
			    unclickable in the desktop app (owner report). The old
			    flex-wrap (narrow-window wave, 2026-09-17) folded the row
			    onto two lines below the sidebar threshold — owner rejected
			    it (2026-09-20): one row always, the search shrinks (see
			    the header-band comment on the column below). */}
			{/* Header band (owner, 2026-09-20): the controls sit IN the
			    header's visual row — top-2 aligns with the sidebar toggle's
			    band (header py-2, toggle h-9), every control slimmed to 36px.
			    The width cap lives HERE on the absolute element (100% resolves
			    against the full-bleed parent) — the row NEVER wraps (owner
			    rejected the two-row fold); in narrow windows the search is
			    the flexible element and shrinks instead. */}
			<div data-graph-right-chrome="" className="lh-no-drag lh-wco-floating absolute top-2 z-10 flex flex-col items-end gap-2">
			{/* z-20 (2026-09-20): the row paints above the cost number below
			    it — without this, the later-in-DOM cost control layered over
			    the settings/coverage dropdowns (owner report), still hoverable
			    and clickable on top of them. The row is a stacking context, so
			    its open dropdowns cover the number; clicks land on the panel. */}
			<div className="relative z-20 flex max-w-full min-w-0 items-start gap-2">
				{/* The actions row (empty-graph chrome wave, owner 2026-09-25):
				    Import Notes always — the empty graph's entry point; search +
				    settings only when nodes exist, fading in on their mount. */}
				{folderFilter}
				<GraphChromeRow
					isEmpty={isEmpty}
					nodes={snapshot?.propositions}
					clusters={snapshot?.clusters}
					query={query}
					onQuery={setQuery}
					noMatch={snapshot !== null && visibleIds.size === 0 && query.trim() !== ""}
					importing={importing}
					searchInputRef={searchInputRef}
					onImportFiles={onImportFiles}
					onOpenChains={() => setChainsOpen(true)}
					onFit={() => rendererRef.current?.fit()}
					hasDetails={snapshot?.edges.some(e => e.relation === "Detail von")}
					level={level} onZoom={i => rendererRef.current?.zoomTo(i)}
					onRearrange={snapshot?.clusters.some(c => c.topic || c.subjectId) ? () => {
						setSelected(null);
						rendererRef.current?.rearrange();
					} : undefined}
				/>
			</div>

			<NotesImportErrors errors={notesImport.errors} />
			<NotesImportNotices notices={notesImport.notices} />
			{(pipelineRuns.length > 0 || !!costs?.runs.length) && <GraphCostControl costs={costs} runs={pipelineRuns} />}
			</div>

			<AnimatePresence>
				{selected && snapshot && !isEmpty && (
					<NodeCard key={selected.node.id} selection={selected} snapshot={snapshot} onLayout={placeInspector}
						visible={visibleIds} onClose={() => setSelected(null)}
						onSelect={id => followConnection(id, [...selected.trail, selected.node.id])}
						onBack={selected.trail.length ? () => followConnection(selected.trail.at(-1)!, selected.trail.slice(0, -1)) : undefined} />
				)}
			</AnimatePresence>
			{/* The chain table overlay (chains-overlay plan, 2026-09-29):
			    ABSOLUTE INSIDE the graph area (the session-overlay idiom —
			    never a body portal) so the app chrome stays sharp and
			    reachable; the overlay itself is read-only toward the graph
			    and owns its selection.
			    LAST CHILD OF THE ROOT, DELIBERATELY (owner, 2026-09-29
			    night): app-region subtraction resolves by DOM order, not
			    z-index — mounted earlier, the chrome's lh-no-drag column
			    punched dead zones through the overlay's TopBar drag band
			    (over the counts, around the search field). A full-bleed
			    surface covering a drag band must paint AFTER everything it
			    covers. (DeleteNodeDialog is body-portaled — DOM-irrelevant
			    here.) */}
			<ChainTableOverlay
				open={chainsOpen}
				nodes={snapshot?.propositions ?? []}
				chains={snapshot?.chains ?? []}
				sessions={snapshot?.sessions ?? {}}
				fileSources={snapshot?.fileSources ?? {}}
				onClose={() => {
					setChainsOpen(false);
					onChainSelectClose?.();
				}}
				selectMode={chainSelectOpen}
				controlledSelection={practiceSelection}
				onSelectionChange={(ids) => {
					// Resolve ids → nodes against the live snapshot; the
					// caller holds the pick set (count + seed).
					const props = snapshot?.propositions ?? [];
					const picked: { id: string; name: string; statement: string }[] = [];
					for (const id of ids) {
						const n = props.find((node) => node.id === id);
						if (n) picked.push({ id: n.id, name: n.name, statement: n.statement });
					}
					onPracticeSelectionChange?.(picked);
				}}
			/>		</div>
	);
}
