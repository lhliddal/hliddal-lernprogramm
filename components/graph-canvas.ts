"use client";

/**
 * The hand-rolled single-canvas graph renderer (decided 2026-09-13 after
 * the research pass — docs/research/graph-rendering.md, Option B).
 *
 * Replaces sigma.js. Why: sigma gave us WebGL node/edge rendering,
 * picking, and a camera, but our cluster regions had to live on foreign
 * canvases injected next to its private DOM stack, drawn from a separate
 * event loop — so hulls lagged behind nodes during pan, raced sigma's
 * canvas sizing on renderer rebuilds, and every camera event re-rasterized
 * the full hull canvas (GPU spikes + audible coil whine). At our scale
 * (338 → low thousands of nodes) one Canvas 2D is comfortably inside
 * 60fps territory, and a single loop makes the desync class of bugs
 * structurally impossible.
 *
 * Architecture (the canonical pattern — browser.engineering, MDN
 * "Optimizing canvas", web.dev canvas performance):
 *   - The renderer receives world positions, edges, clusters, colors and
 *     filters. Dragging and explicit layout controls reheat the shared simulation.
 *   - ONE canvas, ONE requestAnimationFrame loop with a dirty flag. Input
 *     and DOM events only mutate state and mark dirty; the loop draws at
 *     most once per frame with every layer under the same camera —
 *     regions → edges → nodes → hover → labels.
 *   - Camera: d3-zoom supplies the verified pan / zoom-to-cursor / pinch
 *     math (screen = world·k + [x,y]). The camera lives in the renderer
 *     instance, so routine refetches and settings changes never move it.
 *   - Picking: nearest-node distance check (µs at our scale), with a
 *     PICKING_PAD so the whole hover halo is hit-testable.
 *
 * The zoom ratio (kFit / k) reveals subjects, topic groups, topics and
 * individual nodes. Missing levels are skipped. The geometry is stable.
 *
 * Relief is baked into the region bitmap. At closer scales the nodes
 * catch light from the same direction. Hover and selection bring the
 * topic and direct connections forward without moving any hit target.
 * No rAF is scheduled while idle.
 *
 * Unit tests cover the pure helpers (tests/graph-canvas.test.ts); the
 * class itself is DOM-bound and exercised live. Module scope stays
 * DOM-free so the file imports cleanly under Node.
 */

import { select } from "d3-selection";
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from "d3-zoom";
import type { Simulation, SimulationLinkDatum } from "d3-force";
import { clusterHue, graphFocus, graphHeadings, topicBridges, overlapsLabel, preferAbove, placeLabel, type Heading, type LabelBox, type Pt } from "./cluster-geometry.ts";
import type { Cluster, GraphEdge, RenderedMode } from "@/src/core";
import {
	CHARGE_STRENGTH,
	CLUSTER_PULL_STRENGTH,
	createGraphSimulation,
	DEFAULT_PHYSICS_TUNING,
	DEFAULT_REGION_TUNING,
	sanitizePhysicsTuning,
	sanitizeRegionTuning,
	subjectLabel,
	type PhysicsTuning,
	type RegionTuning,
	INCREMENTAL_GRAVITY,
	LINK_DISTANCE,
	type DepthAnchorMode,
	type GraphRenderSettings,
	type LayoutNode,
	type Position,
} from "@/src/core";

export type { GraphRenderSettings };

// ─── Public data contract ──────────────────────────────────────────────────

/** One node to draw: world-space position + the short glanceable label. */
export interface CanvasNode {
	id: string;
	x: number;
	y: number;
	label: string;
}

/** One directed edge of the DERIVED view (chains-primary, 2026-09-30):
 *  premise → implication node → conclusion, UNTYPED, all PLAIN
 *  single-shaft arrows — there is no double-shaft glyph anywhere
 *  (the 2026-09-14 ruling died with typed edges). An argument renders
 *  as its geometry: co-premise lines converge HEADLESS onto the
 *  implication point, one arrowed line leaves it; a single-premise
 *  argument is one ordinary arrow (see deriveView). */
export type CanvasEdge = GraphEdge;

/** Implication-node ids (the mint law: newGraphChainId in core/graph.ts).
 *  On the canvas an imp node is PURE GEOMETRY (owner, rendering arc
 *  2026-09-30): invisible — no disc, no label — and UNPICKABLE,
 *  excluded from every hit-test path. Exported for the test pin. */
export const isImpNodeId = (id: string): boolean => id.startsWith("arg_");

/** One cluster region: member node ids + the LLM-coined label (or null). */
export type CanvasCluster = Cluster;

/** Cluster region + label lightness (HSL %), per rendered mode — the
 *  hues come from clusterHue, only the lightness follows the page. */
export interface ClusterLightness {
	ring: number;
	label: number;
}

/** Dark keeps the original 60% regions / 78% labels; light darkens both so
 *  the pastel regions and their labels read on the paper background. */
export const CLUSTER_LIGHTNESS: Record<RenderedMode, ClusterLightness> = {
	dark: { ring: 60, label: 78 },
	light: { ring: 42, label: 30 },
};

/** Theme colors, resolved to #rrggbb by the caller (canvas wants hex,
 *  and the renderer must not read CSS itself). */
export interface CanvasColors {
	background?: string;
	node: string;
	edge: string;
	label: string;
	hoverText: string;
	clusterLightness: ClusterLightness;
}

export interface CanvasData {
	nodes: CanvasNode[];
	edges: CanvasEdge[];
	/** The LOGICAL arrows (proposition→conclusion, imp contracted) the
	 *  depth force consumes — absent = the sim derives depth from the
	 *  drawn edges (legacy). Optional so non-graph callers of the
	 *  renderer stay simple. */
	logicalEdges?: CanvasEdge[];
	/** The imp chain linkage — the depth pass anchors each junction at
	 *  the premises/conclusion midpoint (owner, 2026-09-30). */
	impLinks?: ReadonlyArray<{ id: string; premises: ReadonlyArray<string>; conclusion: string }>;
	clusters: CanvasCluster[];
	colors: CanvasColors;
	/** Body font family (labels must match the app typography). */
	fontFamily: string;
}

export interface RendererCallbacks {
	/** A node was clicked (screen position included for card anchoring). */
	onSelect: (nodeId: string, screenPos: Pt) => void;
	/** Right-click: the picked node (canvas-relative screen position) or
	 *  null when the pointer hit empty stage — the caller opens/closes
	 *  its context menu accordingly. (node interlude, wave 7) */
	onContext: (nodeId: string | null, screenPos: Pt) => void;
	/** The empty stage was clicked. */
	onStageClick: () => void;
	/** Any camera move (pan/zoom) — the caller dismisses anchored UI and
	 *  persists the camera (view state). */
	onCameraMove: (transform: { k: number; x: number; y: number }) => void;
	/** The live sim settled after a drag: commit the new rest state
	 *  (the caller PUTs it to the positions ledger). */
	onCommit: (positions: Record<string, Position>) => void;
}

// ─── Constants (ported verbatim from the sigma view) ────────────────────────

const LABEL_SIZE = 12; // the reference label size the wrap-width ratio is taken against
const LABEL_WEIGHT = "500";
const MAX_ZOOM = 40;

/** Region (cluster) labels — wave 7's session names made the labels
 *  LONG: imported-file paths and renamed chat titles. They wrap at a
 *  screen-fixed width (the labels are viewer-relative — this px value
 *  is exact on screen at any zoom), capped at a line count with an
 *  ellipsis on the last line (owner, 2026-09-23: wrap, cap 2–3 lines,
 *  ellipsize — a bounded footprint that keeps most of the path
 *  visible). */
const REGION_LABEL_MAX_WIDTH = 220; // screen px
const REGION_LABEL_MAX_LINES = 3;
const REGION_LABEL_LINE_HEIGHT = 1.3;

/** Wrap one region label: word-wise first (session names), then
 *  char-wise for words alone wider than the max (long file paths — the
 *  node-label discipline), capped at maxLines. Overflow folds into the
 *  last line, ellipsized to fit. measure is the canvas measureText (or a
 *  fake in tests) — pure otherwise. */
export function wrapRegionLabel(
	text: string,
	maxWidth: number,
	maxLines: number,
	measure: (s: string) => number,
): string[] {
	if (maxLines < 1) return [text];
	if (measure(text) <= maxWidth) return [text];
	const lines: string[] = [];
	const pending: string[] = text.split(/\s+/).filter(Boolean);
	// Fill up to maxLines-1 lines; the remainder becomes the last line.
	while (pending.length > 0 && lines.length < maxLines - 1) {
		let line = "";
		while (pending.length > 0) {
			let word = pending[0]!;
			const candidate = line ? `${line} ${word}` : word;
			if (measure(candidate) <= maxWidth) {
				line = candidate;
				pending.shift();
				continue;
			}
			if (!line) {
				// The word alone overflows: char-split it, the remainder stays
				// pending for the next line (paths have no spaces to help).
				const chars = graphemes(word);
				let chunk = "";
				let used = 0;
				while (used < chars.length && measure(chunk + chars[used]) <= maxWidth) chunk += chars[used++];
				word = chars.slice(used).join("");
				if (chunk) {
					lines.push(chunk);
					pending[0] = word;
				} else {
					// Degenerate: one char exceeds the width — keep it whole so
					// the label can never vanish entirely.
					lines.push(word);
					pending.shift();
				}
				line = "";
			}
			break;
		}
		if (line) lines.push(line);
		if (!line && lines.length > 0 && pending.length > 0) continue;
		if (!line && lines.length === 0) break;
	}
	// The remainder rides as the last line: plain if it fits, ellipsized
	// down to the width if not.
	let rest = pending.join(" ");
	if (!rest) return lines;
	if (measure(rest) <= maxWidth) {
		lines.push(rest);
		return lines;
	}
	const tail = graphemes(rest);
	while (tail.length > 1 && measure(`${tail.join("")}…`) > maxWidth) tail.pop();
	lines.push(`${tail.join("")}…`);
	return lines;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** The user-perceived characters of `s` (emoji, flags and accented letters
 *  stay whole) — the only safe units to split a label between. */
function graphemes(s: string): string[] {
	return Array.from(graphemeSegmenter.segment(s), (g) => g.segment);
}

/** Keep the stored title intact. Both legacy and current titles can carry a prefix. */
export function regionLines(label: string, subject: string | undefined, width: number, limit: number, measure: (s: string) => number, parent?: string) {
	const code = subjectLabel(subject);
	const context = parent ?? code;
	if (!context) return wrapRegionLabel(label, width, limit, measure);
	const prefix = [context, code, subject].filter(Boolean).map(name => name + " · ").find(start => label.startsWith(start));
	const topic = prefix ? label.slice(prefix.length) : label;
	const first = wrapRegionLabel(context, width, 1, measure);
	const parts = topic.split(" · ");
	if (limit >= 3 && parts.length === 2 && measure(topic) > width && parts.every(part => measure(part) <= width)) {
		return [...first, ...parts];
	}
	return [...first, ...wrapRegionLabel(topic, width, limit - 1, measure)];
}

/** Label-only cluster patch (rename-shuffle fix, 2026-09-23): apply a set
 *  of live label updates to the data-side cluster records AND the built
 *  region meta (re-wrapping the changed entries with the provided
 *  measure — the same wrap a geometry build would produce). The
 *  hull-silence guard travels here: a cluster whose CURRENT label is
 *  null is a gone record — no rename can reach it. Pure, in-place on the
 *  provided arrays; returns whether anything changed (the caller only
 *  redraws when it did). Exported for tests. */
export function applyClusterLabels(
	clusters: { id: string; label: string | null }[],
	regionMeta: Pick<Heading, "subjectTitle" | "parent" | "id" | "label" | "lines" | "width">[],
	labels: ReadonlyMap<string, string | null>,
	maxWidth: number,
	maxLines: number,
	measure: (s: string) => number,
): boolean {
	let changed = false;
	for (const cluster of clusters) {
		if (!labels.has(cluster.id)) continue;
		if (cluster.label == null) continue; // hull silence: gone records stay silent
		const label = labels.get(cluster.id) ?? null;
		if (label === cluster.label) continue;
		cluster.label = label;
		changed = true;
	}
	if (!changed) return false;
	for (const rm of regionMeta) {
		if (!labels.has(rm.id)) continue;
		if (rm.label == null) continue;
		const label = labels.get(rm.id) ?? null;
		rm.label = label;
		delete rm.width;
		rm.lines = label
			? regionLines(label, rm.subjectTitle, maxWidth, maxLines, measure, rm.parent)
			: null;
	}
	return true;
}
const LABEL_MAX_WIDTH = 170; // wrap width at the reference label size, world units
const LABEL_GAP = 2.9; // world units between node edge and first label line (the 2px-at-fit reference ÷ 0.69)
const LABEL_LINE_HEIGHT = 1.3;
/** The node→cluster label cross-fade spans gate × this (camera-ratio
 *  units) — PROPORTIONAL since 2026-09-17. The old absolute span (0.5
 *  ratio) read as a 100% relative change at the old 0.5 gate but a bare
 *  12% sliver at the tuned 8x gate (ratio 4): "lower zoom levels naturally
 *  produce a longer transitionary period while higher ones are more
 *  abrupt" — the user's exact observation. Proportional keeps ONE
 *  transitionary feel at any gate; at the 8x default the handoff fades
 *  across a full stop (8x → 12x). */
export const LABELS_FADE_RATIO = 0.5;

const GLOW_SCALE = 1.7; // halo outer radius = node radius x this (proportional, like blurring a copy of the disc)
const GLOW_ALPHA = 0.3; // halo opacity at the disc edge, fading outward
const FOCUS_FADE_MS = 180;
const ZOOM_EASE_MS = 45; // wheel-zoom glide: exponential-ease time constant (~250ms per notch)

/** Extra pickable radius (px) beyond the disc — the whole halo is
 *  hit-testable (the old flicker fix, minus the picking shader). */
const PICKING_PAD = 10;

/** Click vs drag threshold: pointer travel under this many px is a click. */
const CLICK_SLOP = 4;
/** Live-sim tuning — see the class doc comment. */
const LIVE_ALPHA_DECAY = 0.05; // snappier anneal than the settle's 0.0228
const DRAG_ALPHA_TARGET = 0.3; // d3-drag's own reheat constant
const SIM_SETTLE_ALPHA = 0.005; // below this, the sim counts as settled
const COMMIT_DEBOUNCE_MS = 250; // settle → ledger PUT delay (new drags cancel)

/** The relief is baked into a single low-resolution bitmap. A moving
 *  layout reuses it between rebuilds. Pan and zoom only resample it. */
const REGION_EVERY = 3; // live-sim frames: rebuild every Nth, blit the rest



/** One horizontal+vertical box-blur round over PREMULTIPLIED RGBA
 *  (Float32, stride 4, length w*h*4). Premultiplying first is what keeps
 *  the blur halo-free: blurring non-premultiplied RGB over varying alpha
 *  bleeds solid color into transparent space. Pure: DOM-free, tested. */
export function boxBlurRound(
	src: Float32Array,
	tmp: Float32Array,
	dst: Float32Array,
	w: number,
	h: number,
	radius: number,
): void {
	if (radius <= 0) {
		dst.set(src);
		return;
	}
	const div = radius * 2 + 1;
	// Horizontal: src → tmp (clamped window, running sum).
	for (let y = 0; y < h; y++) {
		const row = y * w * 4;
		let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
		for (let x = -radius; x <= radius; x++) {
			const i = row + Math.min(Math.max(x, 0), w - 1) * 4;
			sum0 += src[i]!;
			sum1 += src[i + 1]!;
			sum2 += src[i + 2]!;
			sum3 += src[i + 3]!;
		}
		for (let x = 0; x < w; x++) {
			const o = row + x * 4;
			tmp[o] = sum0 / div;
			tmp[o + 1] = sum1 / div;
			tmp[o + 2] = sum2 / div;
			tmp[o + 3] = sum3 / div;
			const addI = row + Math.min(x + radius + 1, w - 1) * 4;
			const subI = row + Math.max(x - radius, 0) * 4;
			sum0 += src[addI]! - src[subI]!;
			sum1 += src[addI + 1]! - src[subI + 1]!;
			sum2 += src[addI + 2]! - src[subI + 2]!;
			sum3 += src[addI + 3]! - src[subI + 3]!;
		}
	}
	// Vertical: tmp → dst.
	for (let x = 0; x < w; x++) {
		const col = x * 4;
		let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0;
		for (let y = -radius; y <= radius; y++) {
			const i = col + Math.min(Math.max(y, 0), h - 1) * w * 4;
			sum0 += tmp[i]!;
			sum1 += tmp[i + 1]!;
			sum2 += tmp[i + 2]!;
			sum3 += tmp[i + 3]!;
		}
		for (let y = 0; y < h; y++) {
			const o = col + y * w * 4;
			dst[o] = sum0 / div;
			dst[o + 1] = sum1 / div;
			dst[o + 2] = sum2 / div;
			dst[o + 3] = sum3 / div;
			const addI = col + Math.min(y + radius + 1, h - 1) * w * 4;
			const subI = col + Math.max(y - radius, 0) * w * 4;
			sum0 += tmp[addI]! - tmp[subI]!;
			sum1 += tmp[addI + 1]! - tmp[subI + 1]!;
			sum2 += tmp[addI + 2]! - tmp[subI + 2]!;
			sum3 += tmp[addI + 3]! - tmp[subI + 3]!;
		}
	}
}

/** Geometry constants are WORLD UNITS (the 2026-09-15 pivot): node/
 *  label/arrowhead sizes come from the settings directly — the same law
 *  as linkDistance — so the world scale is canonical and never depends on
 *  the graph's extent or the viewport. Camera zoom scales them with the
 *  graph (Obsidian-style); edge widths and hull borders stay
 *  viewer-relative hairlines (÷ k); cluster labels stay screen-fixed
 *  (px at any zoom). kFit survives ONLY as the label-gate's "1×"
 *  reference (zoomRatioOf) — a pure LOD threshold, no geometry reads it. */

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

// ─── Pure helpers (unit-tested) ─────────────────────────────────────────────

/**
 * The sigma-compatible "camera ratio": 1 at fit zoom, SMALLER when zoomed
 * in (ratio = kFit / k). The persisted labelZoom setting is denominated in
 * these units, so the gate semantics survive the renderer swap unchanged.
 */
export function zoomRatioOf(kFit: number, k: number): number {
	return kFit / k;
}

/**
 * Node-label opacity at a given camera ratio: 1 at/below the labelZoom
 * threshold, fading to 0 across a span of labelZoom x LABELS_FADE_RATIO
 * (see there). Cluster labels use `1 - this` over the same span — the
 * two cross-fade and never coexist at full opacity.
 */
export function labelAlpha(
	ratio: number,
	labelZoom: number,
	span = labelZoom * LABELS_FADE_RATIO,
): number {
	return clamp01(1 - (ratio - labelZoom) / span);
}

/** Shift the same zoom control by the number of intermediate steps. At
 * default settings, fit shows subjects, ~1.5× groups, ~2.2× topics. */
export function headingLevels(ratio: number, gate: number, subjects: number, parents: boolean, fit = 1) {
	const zoom = 2 * gate / ratio;
	const fade = (start: number, end: number) => {
		const t = clamp01((zoom - start) / (end - start));
		return t * t * (3 - 2 * t);
	};
	const first = subjects ? fade(1, 1.4) : 1;
	const second = subjects ? fade(1.6, 2.15) : fade(1, 1.4);
	const steps = 1 + (subjects ? 0.5 : 0) + (parents ? 0.5 : 0);
	const nodes = labelAlpha(ratio, Math.max(fit / MAX_ZOOM, gate / steps));
	const children = subjects === 1 ? 1 : first;
	return {
		nodes,
		subject: 1 - first,
		parent: children * (1 - second),
		leaf: children * (1 - nodes),
		nested: second * (1 - nodes),
	};
}

function nodeBounds(nodes: Pt[]) {
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const { x, y } of nodes) {
		minX = Math.min(minX, x);
		maxX = Math.max(maxX, x);
		minY = Math.min(minY, y);
		maxY = Math.max(maxY, y);
	}
	return { minX, minY, maxX, maxY };
}

/** The floating toolbar and composer sit inside the canvas. Reserve their
 * bands at initial fit, with proportionally less space on short screens. */
export function graphFit(box: Parameters<typeof fitTransform>[0], w: number, h: number) {
	const top = Math.min(54, h * 0.1);
	const available = h - top - Math.min(154, h * 0.25);
	const padding = Math.min(34, w * 0.12, available * 0.12);
	const fit = fitTransform(box, w, available, padding, 5);
	return { ...fit, y: fit.y + top };
}

/** The camera transform that frames `bbox` in a w×h viewport with padding. */
export function fitTransform(
	bbox: { minX: number; maxX: number; minY: number; maxY: number },
	w: number,
	h: number,
	padding: number,
	maxScale = Infinity,
): { x: number; y: number; k: number } {
	const bw = Math.max(bbox.maxX - bbox.minX, 1e-6);
	const bh = Math.max(bbox.maxY - bbox.minY, 1e-6);
	const k = Math.min((w - 2 * padding) / bw, (h - 2 * padding) / bh, maxScale);
	const cx = (bbox.minX + bbox.maxX) / 2;
	const cy = (bbox.minY + bbox.maxY) / 2;
	return { x: w / 2 - cx * k, y: h / 2 - cy * k, k };
}

/** The arrowhead geometry for a directed edge a→b: shaft endpoints
 *  (clear of both node discs) and the head triangle (tip on the target
 *  disc edge, wideness = 0.8 × head length — the sigma arrow shape). */
/** One complete arrow glyph: shaft + head triangle. */
export interface ArrowGeom {
	shaftFrom: Pt;
	shaftTo: Pt;
	tip: Pt;
	left: Pt;
	right: Pt;
}

export function arrowGeometry(
	a: Pt,
	b: Pt,
	fromRadius: number,
	toRadius: number,
	headLength: number,
): ArrowGeom | null {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const len = Math.hypot(dx, dy);
	if (len < 1e-6) return null; // degenerate (coincident) — skip
	const ux = dx / len;
	const uy = dy / len;
	const tip = { x: b.x - ux * toRadius, y: b.y - uy * toRadius };
	const base = { x: tip.x - ux * headLength, y: tip.y - uy * headLength };
	const halfW = 0.4 * headLength;
	return {
		shaftFrom: { x: a.x + ux * fromRadius, y: a.y + uy * fromRadius },
		shaftTo: base,
		tip,
		left: { x: base.x - uy * halfW, y: base.y + ux * halfW },
		right: { x: base.x + uy * halfW, y: base.y - ux * halfW },
	};
}


/** Nearest node within maxDist of a screen point (linear scan — µs at
 *  our scale; a spatial grid only earns its keep past ~10k nodes). */
export function pickNearest<T extends { id: string; x: number; y: number }>(
	nodes: T[],
	px: number,
	py: number,
	maxDist: number,
): T | null {
	let best: T | null = null;
	let bestD = maxDist * maxDist; // compare squared distances
	for (const n of nodes) {
		const d = (n.x - px) ** 2 + (n.y - py) ** 2;
		if (d < bestD) {
			bestD = d;
			best = n;
		}
	}
	return best;
}

// ─── Canvas text helpers (ported verbatim) ─────────────────────────────────

/** "#rrggbb" + alpha → "rgba(...)". */
function rgbaFromHex(hex: string, alpha: number): string {
	const r = Number.parseInt(hex.slice(1, 3), 16);
	const g = Number.parseInt(hex.slice(3, 5), 16);
	const b = Number.parseInt(hex.slice(5, 7), 16);
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Word-wrap for canvas text. Never truncates: overlong single words are
 *  hard-broken by character so no line ever exceeds maxWidth. */
function wrapLabel(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
	const lines: string[] = [];
	for (const word of text.split(/\s+/).filter(Boolean)) {
		const last = lines.length > 0 ? lines[lines.length - 1]! : null;
		if (last !== null) {
			const joined = `${last} ${word}`;
			if (context.measureText(joined).width <= maxWidth) {
				lines[lines.length - 1] = joined;
				continue;
			}
		}
		let chunk = "";
		for (const char of graphemes(word)) {
			if (chunk && context.measureText(`${chunk}${char}`).width > maxWidth) {
				lines.push(chunk);
				chunk = char;
			} else {
				chunk += char;
			}
		}
		if (chunk) lines.push(chunk);
	}
	return lines;
}

// ─── The renderer ───────────────────────────────────────────────────────────

function graphLayer() {
	return { nodes: new Path2D(), local: edgePaths(), bridges: null as ReturnType<typeof edgePaths> | null };
}

function edgePaths() {
	return { solid: new Path2D(), related: null as Path2D | null, inferred: null as Path2D | null, heads: new Path2D() };
}

export class GraphCanvasRenderer {
	private canvas: HTMLCanvasElement;
	private ctx: CanvasRenderingContext2D;
	private callbacks: RendererCallbacks;
	private zoomBehavior: ZoomBehavior<HTMLCanvasElement, unknown>;
	private transform: ZoomTransform = zoomIdentity;
	/** Set once the first fit happens; the camera then survives setData. */
	private hasFit = false;
	/** Last-synced CSS size — the resize anchor computes the world point
	 *  under the PRE-resize viewport center from these (ResizeObserver
	 *  callbacks already see the NEW size in clientWidth/Height). */
	private viewW = 0;
	private viewH = 0;
	/** The k that frames the whole graph — the label-gate's "1×". */
	private kFit = 1;
	/** World-space bounds of the current nodes — fit() and the resize-time
	 *  kFit refresh share it (computed once per setData, not per resize). */
	private worldBBox: { minX: number; maxX: number; minY: number; maxY: number } | null = null;

	private data: CanvasData | null = null;
	/** id -> node for the current data (avoids O(n^2) scans). */
	private nodeById = new Map<string, CanvasNode>();
	private settings: GraphRenderSettings | null = null;
	private visible: ReadonlySet<string> | null = null;

	// ── Live physics ──
	// One d3-force sim shared with the server settle (createGraphSimulation
	// in @/src/core): dragging pins fx/fy and reheats (alphaTarget), release
	// un-pins and the sim anneals; once alpha drops below SIM_SETTLE_ALPHA
	// the new rest state is debounced-committed via onCommit. The sim mutates
	// data.nodes IN PLACE (they ARE the sim nodes — zero copying), so every
	// tick just bumps geoVersion and the draw loop rebuilds geometry.
	private sim: Simulation<LayoutNode, SimulationLinkDatum<LayoutNode>> | null = null;
	private simById = new Map<string, LayoutNode>();
	private simActive = false;
	private dragId: string | null = null;
	private dragOrigin: Pt | null = null;
	private simMoved = false; // any real movement since the last commit
	private commitTimer: ReturnType<typeof setTimeout> | null = null;

	private frameId: number | null = null;
	private dirty = true;
	/** True while tick() runs: markDirty inside the loop (d3's zoom event
	 *  fires from advanceZoom) must NOT schedule — the loop schedules
	 *  itself below. Un-guarded, each glide frame leaked an extra queued
	 *  tick and draws multiplied per displayed frame (20fps zoom bug). */
	private inTick = false;

	// The open card holds focus after the pointer leaves the node.
	private selectedId: string | null = null;
	private hoverId: string | null = null;
	private focusId: string | null = null; // retained through the outgoing fade
	private focusFade = 0;
	private focusFrom = 0;
	private focusTarget = 0;
	private focusStart = 0;
	// Smooth wheel zoom: wheel events accumulate a target scale (cursor-
	// anchored); each tick eases the camera toward it instead of jumping.
	private zoomTarget: { k: number; x: number; y: number } | null = null;
	private readonly reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
	private regroup: { start: number; moves: Array<{ node: CanvasNode; from: Pt; to: Pt }> } | null = null;
	/** Clock for frame-rate-independent easing (updated every tick). */
	private lastTickAt = 0;
	private animating = false;

	private resizeObserver: ResizeObserver;
	private downPos: Pt | null = null;

	// ── Cached world geometry ─────────────────────────────────────────────
	// Everything above is drawn per frame; everything below is derived from
	// data, visibility and settings (geoVersion). Changing the focused
	// node invalidates only the path split, never the region bitmap.
	private geoVersion = 0; // bump = geometry inputs changed
	private builtVersion = -1; // version the cache was built at
	private base = graphLayer();
	private bridges: ReturnType<typeof topicBridges> | null = null;
	private overview: Path2D[] = [];
	private front: (ReturnType<typeof graphLayer> & ReturnType<typeof graphFocus>) | null = null;
	private regionCanvas: HTMLCanvasElement | null = null;
	/** World rect the bitmap covers (drawImage target coords). */
	private regionRect: { minX: number; minY: number; w: number; h: number } | null = null;
	/** Region labels: cluster centroid + hue, computed at splat build. */
	private regionMeta: Heading[] = [];
	private regionTuning: RegionTuning = DEFAULT_REGION_TUNING;
	private physicsTuning: PhysicsTuning = DEFAULT_PHYSICS_TUNING;
	/** Gravity center for the live sim (graph bbox centroid at setData). */
	private simCenter: Pt = { x: 0, y: 0 };
	private regionBuiltVersion = -1;
	private frameCount = 0; // draw counter for the live-sim splat throttle
	private labelLines = new Map<string, { lines: string[]; width: number }>();

	constructor(
		canvas: HTMLCanvasElement,
		callbacks: RendererCallbacks,
		/** The caller's persisted camera (view state — localStorage): when
		 *  present it REPLACES the first-open fit; the graph opens exactly
		 *  where the user left it (2026-09-15: a default zoom exists only
		 *  on first open, ever). Invalid shapes fall back to fit. */
		initialCamera?: { k: number; x: number; y: number } | null,
	) {
		this.canvas = canvas;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("2d context unavailable");
		this.ctx = ctx;
		this.callbacks = callbacks;

		// d3-zoom owns pan / wheel zoom-to-cursor / touch pinch; every
		// transform change just marks dirty (draws happen in OUR loop).
		this.zoomBehavior = zoom<HTMLCanvasElement, unknown>()
			.scaleExtent([0.02, MAX_ZOOM])
			.on("zoom", ({ transform }) => {
				this.transform = transform;
				if (this.hoverId && !this.dragId) this.setHover(null);
				this.markDirty();
				// The transform doubles as the persistence payload (view state).
				this.callbacks.onCameraMove(transform);
			});
		select(canvas)
			.call(this.zoomBehavior)
			// No surprise dblclick-zoom (sigma had none).
			.on("dblclick.zoom", null)
			// Wheel is OURS now: d3's instant per-notch jump felt janky; the
			// eased glide below replaces it (pan and pinch stay d3's).
			.on("wheel.zoom", null);

		canvas.addEventListener("wheel", this.onWheel, { passive: false });
		canvas.addEventListener("pointermove", this.onPointerMove);
		canvas.addEventListener("pointerdown", this.onPointerDown);
		canvas.addEventListener("pointerup", this.onPointerUp);
		canvas.addEventListener("pointerleave", this.onPointerLeave);
		// Right-click → the caller's context menu (node interlude). Always
		// preventDefault: the native menu on a full-bleed custom canvas is
		// never useful; the caller decides what (if anything) opens.
		canvas.addEventListener("contextmenu", this.onContextMenu);

		// The persisted camera: replace the default with wherever the user
		// left the graph. Applied through the zoom behavior so d3's internal
		// state and ours agree (the same path fit() uses); hasFit so neither
		// the ResizeObserver nor setData re-fits over it.
		if (
			initialCamera &&
			typeof initialCamera.k === "number" && Number.isFinite(initialCamera.k) && initialCamera.k > 0 &&
			typeof initialCamera.x === "number" && Number.isFinite(initialCamera.x) &&
			typeof initialCamera.y === "number" && Number.isFinite(initialCamera.y)
		) {
			this.hasFit = true;
			select(canvas).call(
				this.zoomBehavior.transform,
				zoomIdentity.translate(initialCamera.x, initialCamera.y).scale(initialCamera.k),
			);
		}

		this.resizeObserver = new ResizeObserver(() => {
			// The world point under the pre-resize viewport center — the
			// visual anchor the new transform must preserve. Capture it
			// BEFORE syncSize (which updates viewW/H to the new size).
			const prevW = this.viewW;
			const prevH = this.viewH;
			const { x: tx, y: ty, k } = this.transform;
			const wx = (prevW / 2 - tx) / k;
			const wy = (prevH / 2 - ty) / k;
			this.syncSize();
			if (!this.hasFit) this.fit(); // first real size → fit once
			else {
				this.refreshFitZoom(); // the gate's "1×" is viewport-bound
				// Center-anchor (2026-09-17, owner): same world point under
				// the NEW center. Applied through the zoom behavior like every
				// camera move (d3 state, persistence, card-dismiss all agree).
				if (prevW > 0 && prevH > 0 && this.viewW > 0 && this.viewH > 0) {
					select(canvas).call(
						this.zoomBehavior.transform,
						zoomIdentity.translate(this.viewW / 2 - wx * k, this.viewH / 2 - wy * k).scale(k),
					);
				}
			}
			// Redraw SYNCHRONOUSLY: syncSize may have reallocated the backing
			// store (which clears the canvas), and during live window resizes
			// rAF is starved by relayout — a deferred draw would leave the
			// canvas blank for the whole drag (the resize-blanking bug).
			this.draw();
		});
		this.resizeObserver.observe(canvas);
		this.syncSize();
	}

	// ── Public API ──

	setData(data: CanvasData, animate = false): void {
		const previous = this.nodeById;
		const camera = this.transform;
		const { clientWidth: w, clientHeight: h } = this.canvas;
		const oldFit = this.worldBBox && graphFit(this.worldBBox, w, h);
		const fitted = oldFit && Math.abs(camera.k / oldFit.k - 1) < 0.01 &&
			Math.hypot(camera.x - oldFit.x, camera.y - oldFit.y) < 3;
		this.data = data;
		this.bridges = null;
		this.labelLines.clear();
		this.nodeById = new Map(data.nodes.map((n) => [n.id, n]));
		this.worldBBox = data.nodes.length ? nodeBounds(data.nodes) : null;
		const inView = (n: Pt) => {
			const x = camera.applyX(n.x), y = camera.applyY(n.y);
			return x > 0 && x < w && y > 0 && y < h;
		};
		if (!this.hasFit || (animate && (fitted || !data.nodes.some(inView)))) this.fit();
		// The camera may be user-restored (constructor initialCamera) — the
		// gate's "1×" reference still needs the fresh bbox's fit zoom.
		else this.refreshFitZoom();
		// Rebuild the live sim around the fresh nodes. New data means the
		// server spoke (merge or refetch); any pending commit is moot and
		// the graph is at rest until the next drag.
		if (this.commitTimer) {
			clearTimeout(this.commitTimer);
			this.commitTimer = null;
		}
		this.simActive = false;
		this.dragId = null;
		this.simMoved = false;
		if (this.worldBBox) {
			const { minX, minY, maxX, maxY } = this.worldBBox;
			this.simCenter = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
		}
		this.buildSim();
		this.regroup = null;
		if (animate && !this.reducedMotion?.matches) {
			// Start at the previous screen positions even if the bounds have
			// changed. Interpolation only paints the confirmed layout, it
			// never heats the simulation or writes intermediate positions.
			const moves = [];
			for (const node of data.nodes) {
				const old = previous.get(node.id);
				if (!old) continue;
				const from = { x: this.transform.invertX(camera.applyX(old.x)), y: this.transform.invertY(camera.applyY(old.y)) };
				if (Math.hypot(node.x - from.x, node.y - from.y) < 0.01) continue;
				moves.push({ node, from, to: { x: node.x, y: node.y } });
				Object.assign(node, from);
			}
			if (moves.length) this.regroup = { start: performance.now(), moves };
		}
		this.setHover(null);
		this.geoVersion++; // new data → rebuild world geometry
		this.markDirty();
	}

	setSettings(settings: GraphRenderSettings): void {
		this.settings = settings;
		this.geoVersion++; // sizes/wrap width changed → rebuild geometry
		this.markDirty();
	}

	/** Dev tuning for region rendering (session-only, never persisted):
	 *  invalid numbers fall back to defaults — the number inputs can be
	 *  emptied while typing. Forces a region bitmap rebuild. */
	setRegionTuning(input: Partial<RegionTuning>): void {
		this.regionTuning = sanitizeRegionTuning(input);
		this.regionBuiltVersion = -2; // never equals geoVersion → rebuild
		// Off switch turning off: drop the bitmap immediately so the
		// blit stops on the next frame — the rebuild itself skips all
		// compute (buildRegions).
		if (!this.regionTuning.enabled) {
			this.regionCanvas = null;
			this.regionRect = null;
		}
		this.markDirty();
	}

	/** Live-sim physics controls: rebuilds the sim from the CURRENT
	 *  node positions (same node objects — x/y and any drag pin fx/fy
	 *  survive; velocities restart clean, which reads as "re-relax with
	 *  the new feel"). A mid-settle change re-anneals, which is the
	 *  honest response to new physics. An unchanged tuning is a no-op,
	 *  and `reheat: false` (the saved tuning applied on load) only
	 *  rebuilds: re-annealing then would move and re-save the layout on
	 *  every visit. */
	setPhysicsTuning(input: Partial<PhysicsTuning>, reheat = true): void {
		const next = sanitizePhysicsTuning(input);
		const cur = this.physicsTuning;
		if ((Object.keys(next) as (keyof PhysicsTuning)[]).every((k) => next[k] === cur[k])) return;
		this.physicsTuning = next;
		this.buildSim();
		// Reheat: a tuning change re-anneals the layout from its current
		// state, so mode toggles (off/vertical/radial) visibly RE-FORM the
		// graph instead of waiting for the next drag. Mid-drag is safe —
		// buildSim preserved the pinned node's fx/fy.
		if (this.sim && reheat) {
			this.sim.alpha(1);
			this.simActive = true;
		}
		this.markDirty();
	}

	/** Existing saved layouts move only on request. */
	rearrange(): void {
		if (!this.sim || this.dragId) return;
		if (this.commitTimer) clearTimeout(this.commitTimer);
		this.regroup = null;
		this.sim.alpha(1);
		if (this.reducedMotion?.matches) {
			this.sim.tick(Math.ceil(Math.log(SIM_SETTLE_ALPHA) / Math.log(1 - LIVE_ALPHA_DECAY)));
			this.simActive = false;
			this.simMoved = true;
			this.geoVersion++;
			this.scheduleCommit();
		} else {
			this.simActive = true;
		}
		this.markDirty();
	}

	/** Label-only channel (rename-shuffle fix, 2026-09-23): live
	 *  cluster-label updates with NO setData. The rename path used to
	 *  build a fresh snapshot object, which flowed setData → geometry
	 *  rebuild — and the rebuild treats the last-fetched ledger as
	 *  authoritative and cancels any pending drag commit, so a rename
	 *  visibly rewound the whole graph whenever display had drifted
	 *  (recent drag, mid-anneal, physics re-anneal). This channel touches
	 *  ONLY label text: the region meta the draw pass reads plus the
	 *  data-side cluster record (so the next geometry rebuild —
	 *  visibility/settings/size — keeps the fresh label). Nodes, the
	 *  sim, positions, and the pending commit are never touched. */
	setClusterLabels(labels: ReadonlyMap<string, string | null>): void {
		const data = this.data;
		if (!data) return;
		const settings = this.settings;
		// No settings yet → nothing is drawn; patch the data side only and
		// let the next build derive the wrap (same guard the build uses).
		if (!settings) {
			applyClusterLabels(data.clusters, [], labels, REGION_LABEL_MAX_WIDTH, REGION_LABEL_MAX_LINES, () => 0);
			return;
		}
		const ctx = this.ctx;
		const prevFont = ctx.font;
		ctx.font = `${LABEL_WEIGHT} ${settings.clusterLabelSize}px ${data.fontFamily}`;
		const changed = applyClusterLabels(
			data.clusters,
			this.regionMeta,
			labels,
			REGION_LABEL_MAX_WIDTH,
			REGION_LABEL_MAX_LINES,
			(s) => ctx.measureText(s).width,
		);
		ctx.font = prevFont;
		if (changed) this.markDirty();
	}

	setVisible(visible: ReadonlySet<string> | null): void {
		this.visible = visible;
		this.bridges = null;
		if (this.hoverId && visible && !visible.has(this.hoverId)) this.setHover(null);
		this.geoVersion++; // member visibility changes hulls + paths
		this.markDirty();
	}

	setSelected(id: string | null): void {
		this.selectedId = id;
		this.updateFocus();
	}

	/** Frame the current positions, including any manual layout changes. */
	fit(): void {
		this.zoomTarget = null;
		if (!this.data?.nodes.length) return;
		this.worldBBox = nodeBounds(this.data.nodes);
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		if (w < 10 || h < 10) return; // layout not ready yet; the ResizeObserver retries
		const t = graphFit(this.worldBBox, w, h);
		this.kFit = t.k;
		this.hasFit = true;
		select(this.canvas).call(
			this.zoomBehavior.transform,
			zoomIdentity.translate(t.x, t.y).scale(t.k),
		);
	}

	/** Refresh the label-gate's "1×" reference from the current bbox +
	 *  viewport. kFit feeds ONLY zoomRatioOf now (the 2026-09-15 pivot
	 *  removed it from geometry) — so this never touches geoVersion. */
	private refreshFitZoom(): void {
		if (!this.worldBBox) return;
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		if (w >= 10 && h >= 10) this.kFit = graphFit(this.worldBBox, w, h).k;
	}

	destroy(): void {
		if (this.frameId !== null) cancelAnimationFrame(this.frameId);
		if (this.commitTimer) clearTimeout(this.commitTimer);
		this.sim = null;
		this.simActive = false;
		this.dragId = null;
		this.resizeObserver.disconnect();
		select(this.canvas).on(".zoom", null);
		this.canvas.removeEventListener("wheel", this.onWheel);
		this.canvas.removeEventListener("pointermove", this.onPointerMove);
		this.canvas.removeEventListener("pointerdown", this.onPointerDown);
		this.canvas.removeEventListener("pointerup", this.onPointerUp);
		this.canvas.removeEventListener("pointerleave", this.onPointerLeave);
		this.canvas.removeEventListener("contextmenu", this.onContextMenu);
		this.canvas.style.cursor = "";
	}

	// ── Event handlers (state mutation only — never draw) ──

	/** Wheel: accumulate the zoom target; the camera GLIDES toward it in the
	 *  tick loop (cursor-anchored). Sensitivity formula is d3-zoom's own. */
	private onWheel = (e: WheelEvent) => {
		e.preventDefault();
		const delta = -e.deltaY * (e.deltaMode === 1 ? 0.05 : e.deltaMode ? 1 : 0.002);
		const { x, y } = this.eventPos(e);
		const current = this.zoomTarget?.k ?? this.transform.k;
		// Must stay inside the zoomBehavior's scaleExtent [0.02, 40].
		const k = Math.min(Math.max(current * Math.exp(delta), 0.02), MAX_ZOOM);
		this.zoomTarget = { k, x, y };
		// Fresh easing clock so the glide starts gentle, never half-done.
		this.lastTickAt = performance.now();
		this.markDirty();
	};

	private onPointerMove = (e: PointerEvent) => {
		const pos = this.eventPos(e);
		if (this.dragId) {
			const n = this.simById.get(this.dragId);
			if (n) {
				const moved =
					this.dragOrigin !== null &&
					Math.hypot(pos.x - this.dragOrigin.x, pos.y - this.dragOrigin.y) > CLICK_SLOP;
				if (moved) {
					// First real movement: reheat and glue the node to the cursor.
					if (this.commitTimer) {
						clearTimeout(this.commitTimer);
						this.commitTimer = null;
					}
					this.sim?.alphaTarget(DRAG_ALPHA_TARGET);
					this.simActive = true;
					this.markDirty();
				}
				const { x: tx, y: ty, k } = this.transform;
				n.fx = (pos.x - tx) / k;
				n.fy = (pos.y - ty) / k;
			}
			return;
		}
		const node = this.pickAt(pos.x, pos.y);
		if ((node?.id ?? null) !== this.hoverId) this.setHover(node?.id ?? null);
		this.canvas.style.cursor = node ? "pointer" : "";
	};

	private onPointerDown = (e: PointerEvent) => {
		// Primary button only (owner, polish round): a right-press must not
		// pin the node — right-click belongs to the context menu alone, and
		// the right-pointerup must never read as a click (the detail card
		// used to open under the menu).
		if (e.button !== 0) return;
		const pos = this.eventPos(e);
		const node = this.pickAt(pos.x, pos.y);
		if (node && this.sim) {
			// Node press: pin the node (at ITS OWN position — the cursor
			// may be inside the pick pad, off-center). preventDefault kills
			// the compatibility mousedown, so d3-zoom never starts a pan.
			// Physics only reheats once the pointer exceeds CLICK_SLOP —
			// a plain click stays perfectly still.
			e.preventDefault();
			try {
				this.canvas.setPointerCapture(e.pointerId);
			} catch {
				/* capture is best-effort */
			}
			this.dragId = node.id;
			this.dragOrigin = pos;
			const n = this.simById.get(node.id);
			if (n) {
				n.fx = n.x;
				n.fy = n.y;
			}
			this.canvas.style.cursor = "grabbing";
			this.markDirty();
			return;
		}
		this.downPos = pos;
		this.zoomTarget = null; // a pan takes over — cancel any zoom glide
	};

	private onPointerUp = (e: PointerEvent) => {
		if (e.button !== 0) return; // right-click is context-menu territory
		// Node press ending: click (no slop) → select; drag → release-and-relax.
		if (this.dragId) {
			const id = this.dragId;
			this.dragId = null;
			this.dragOrigin = null;
			try {
				this.canvas.releasePointerCapture(e.pointerId);
			} catch {
				/* already released */
			}
			this.canvas.style.cursor = "";
			const n = this.simById.get(id);
			if (n) {
				n.fx = null;
				n.fy = null;
			}
			if (this.simActive) {
				// Real drag: the sim anneals to the new rest state; advanceSim
				// detects the settle and schedules the commit.
				this.sim?.alphaTarget(0);
				this.markDirty();
			} else {
				// Never heated: a plain click on the node.
				this.callbacks.onSelect(id, this.eventPos(e));
			}
			return;
		}
		if (!this.downPos) return;
		const pos = this.eventPos(e);
		const moved = Math.hypot(pos.x - this.downPos.x, pos.y - this.downPos.y);
		this.downPos = null;
		if (moved > CLICK_SLOP) return; // that was a drag (pan), not a click
		const node = this.pickAt(pos.x, pos.y);
		if (node) this.callbacks.onSelect(node.id, pos);
		else this.callbacks.onStageClick();
	};

	/** Right-click: pick the node under the pointer, hand the position to
	 *  the caller (empty stage = null — the caller closes any open menu). */
	private onContextMenu = (e: MouseEvent) => {
		e.preventDefault();
		const pos = this.eventPos(e);
		const node = this.pickAt(pos.x, pos.y);
		this.callbacks.onContext(node?.id ?? null, pos);
	};

	private onPointerLeave = () => {
		if (this.dragId) return; // pointer capture keeps the drag alive
		this.downPos = null;
		this.setHover(null);
	};

	// ── Internals ──

	private eventPos(e: { clientX: number; clientY: number }): Pt {
		const rect = this.canvas.getBoundingClientRect();
		return { x: e.clientX - rect.left, y: e.clientY - rect.top };
	}

	private pickAt(px: number, py: number): CanvasNode | null {
		if (!this.data || !this.settings) return null;
		// Screen positions, filtered to visible nodes.
		const { x: tx, y: ty, k } = this.transform;
		// Discs scale with the camera now: their screen radius is
		// nodeSize × k/kFit; the halo pad stays a constant screen pad.
		// nodeSize is world units now (2026-09-15): the on-screen hit radius
		// is the disc's world radius × the camera zoom, plus the constant
		// screen pad — the whole halo stays hit-testable.
		const maxDist = this.settings.nodeSize * k + PICKING_PAD;
		const projected: { id: string; x: number; y: number }[] = [];
		for (const n of this.data.nodes) {
			if (this.visible && !this.visible.has(n.id)) continue;
			if (isImpNodeId(n.id)) continue; // pure geometry — never picked
			projected.push({ id: n.id, x: n.x * k + tx, y: n.y * k + ty });
		}
		const hit = pickNearest(projected, px, py, maxDist);
		if (!hit) return null;
		return this.nodeById.get(hit.id) ?? null;
	}

	private setHover(nodeId: string | null): void {
		this.hoverId = nodeId;
		this.updateFocus();
	}

	private updateFocus(): void {
		const requested = this.selectedId ?? this.hoverId;
		// Finish the outgoing fade before lighting a different node. Use
		// the latest pointer target when it ends, never queue old targets.
		const switching = this.focusId && requested !== this.focusId && this.focusFade > 0;
		const nodeId = switching && !this.reducedMotion?.matches ? null : requested;
		if (nodeId === (this.focusTarget ? this.focusId : null)) return;
		if (nodeId && nodeId !== this.focusId) {
			this.focusId = nodeId;
			this.builtVersion = -1;
		}
		this.focusFrom = this.focusFade;
		this.focusTarget = nodeId ? 1 : 0;
		this.focusStart = performance.now();
		this.animating = true;
		this.markDirty();
	}

	private markDirty(): void {
		this.dirty = true;
		if (this.frameId === null && !this.inTick) {
			this.frameId = requestAnimationFrame(() => {
				this.frameId = null;
				this.tick();
			});
		}
	}

	private tick(): void {
		this.inTick = true;
		try {
			const now = performance.now();
			// Clamp the dt: a long idle gap must not teleport the ease forward.
			const dt = Math.min(Math.max(now - this.lastTickAt, 8), 100);
			this.lastTickAt = now;
			const zoomAnim = this.advanceZoom(dt);
			const focusAnim = this.advanceFocus();
			const simAnim = this.advanceSim();
			this.draw();
			// Keep frames coming ONLY while an animation is in motion (hover
			// fade, zoom glide, or live physics); an idle graph schedules no
			// rAF at all.
			this.animating = focusAnim || zoomAnim || simAnim;
		} finally {
			this.inTick = false;
		}
		if (this.animating) {
			this.frameId = requestAnimationFrame(() => {
				this.frameId = null;
				this.tick();
			});
		}
	}

	/** One live-sim step; returns true while physics is still in motion.
	 *  Runs only while simActive (drag reheat or post-release anneal). */
	private advanceSim(): boolean {
		if (this.regroup && !this.simActive) {
			const t = this.reducedMotion?.matches ? 1 : clamp01((performance.now() - this.regroup.start) / 360);
			const remaining = (1 - t) ** 3;
			for (const { node, from, to } of this.regroup.moves) {
				node.x = to.x + (from.x - to.x) * remaining;
				node.y = to.y + (from.y - to.y) * remaining;
			}
			this.geoVersion++;
			if (t < 1) return true;
		}
		this.regroup = null;
		if (!this.sim || !this.simActive) return false;
		this.sim.tick();
		// Movement check: did any node actually move (a click-pin that
		// never reheated leaves everything exactly at rest)?
		for (const n of this.sim.nodes()) {
			if (n.vx || n.vy) {
				this.simMoved = true;
				break;
			}
		}
		this.geoVersion++; // positions changed → geometry rebuild in draw()
		// Settled (drag released long ago, alpha annealed away)?
		if (!this.dragId && this.sim.alpha() < SIM_SETTLE_ALPHA) {
			this.simActive = false;
			this.scheduleCommit();
			return false;
		}
		return true;
	}

	/** Debounced rest-state commit. A new drag or setData cancels it. */
	private scheduleCommit(): void {
		if (this.commitTimer) clearTimeout(this.commitTimer);
		this.commitTimer = setTimeout(() => {
			this.commitTimer = null;
			if (!this.data || !this.simMoved) return;
			this.simMoved = false;
			const positions: Record<string, Position> = {};
			for (const n of this.data.nodes) positions[n.id] = { x: n.x, y: n.y };
			this.callbacks.onCommit(positions);
		}, COMMIT_DEBOUNCE_MS);
	}

	/** Hover fade step; returns true while still moving. */
	private advanceFocus(): boolean {
		if (!this.focusId || (this.focusTarget === 1 && this.focusFade === 1)) return false;
		const duration = this.focusTarget ? FOCUS_FADE_MS : 85;
		const t = this.reducedMotion?.matches ? 1 : Math.min((performance.now() - this.focusStart) / duration, 1);
		this.focusFade = this.focusTarget + (this.focusFrom - this.focusTarget) * (1 - t) ** 2;
		// Outgoing fade finished — release the glow node.
		if (!this.focusTarget && this.focusFade === 0) {
			this.focusId = null;
			this.builtVersion = -1;
			this.updateFocus();
			return this.focusId !== null;
		}
		return t < 1;
	}

	/** Zoom glide step: ease k toward the wheel target, keeping the world
	 *  point under the cursor pinned. Frame-rate independent (exponential
	 *  approach, time constant ZOOM_EASE_MS). Returns true while gliding. */
	private advanceZoom(dt: number): boolean {
		const target = this.zoomTarget;
		if (!target) return false;
		const t = this.transform;
		const blend = this.reducedMotion?.matches ? 1 : 1 - Math.exp(-dt / ZOOM_EASE_MS);
		let k = t.k + (target.k - t.k) * blend;
		let done = false;
		if (Math.abs(target.k - k) / target.k < 0.002) {
			k = target.k;
			done = true;
		}
		const scale = k / t.k;
		const x = target.x - (target.x - t.x) * scale;
		const y = target.y - (target.y - t.y) * scale;
		if (done) this.zoomTarget = null;
		// Applied through d3-zoom so constraints + the zoom event (markDirty,
		// onCameraMove) fire exactly as with any other camera change.
		select(this.canvas).call(
			this.zoomBehavior.transform,
			zoomIdentity.translate(x, y).scale(k),
		);
		return !done;
	}

	/** Resize the backing store to the CSS box × devicePixelRatio; all
	 *  drawing then happens in CSS pixels through the DPR transform. */
	private syncSize(): void {
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		const dpr = window.devicePixelRatio || 1;
		const bw = Math.max(1, Math.round(w * dpr));
		const bh = Math.max(1, Math.round(h * dpr));
		if (this.canvas.width !== bw || this.canvas.height !== bh) {
			this.canvas.width = bw;
			this.canvas.height = bh;
		}
		this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		this.viewW = w;
		this.viewH = h;
	}

	/** Derive ALL world geometry from data + visibility + settings.
	 *  Runs when geometry or the focused node changes. Camera movement
	 *  and fading reuse the paths. Sizes are viewport-independent world units. */
	private buildGeometry(): void {
		this.builtVersion = this.geoVersion;
		const data = this.data;
		const settings = this.settings;
		if (!data || !settings) return;

		const nodeR = settings.nodeSize;
		const visible = this.visible;
		const isVisible = (id: string) => !visible || visible.has(id);

		// Split only while a node is active. The fade reuses these paths.
		const focus = this.focusId && this.nodeById.has(this.focusId)
			? graphFocus(this.focusId, data.clusters, data.edges, visible)
			: null;
		this.base = graphLayer();
		this.front = focus ? { ...graphLayer(), ...focus } : null;
		const { base, front } = this;
		for (const n of data.nodes) {
			if (!isVisible(n.id) || isImpNodeId(n.id)) continue;
			const nodesPath = (front?.members.has(n.id) ? front : base).nodes;
			nodesPath.moveTo(n.x + nodeR, n.y);
			nodesPath.arc(n.x, n.y, nodeR, 0, Math.PI * 2);
		}

		// Edge shafts + arrowheads (rendering arc, owner 2026-09-30): all
		// arrows are PLAIN single shafts — the old double-shaft glyph is
		// gone entirely. An argument's geometry: lines INTO an implication
		// node are HEADLESS and run all the way to the imp node's CENTER
		// (co-premise lines converge to a point); the line OUT of it starts
		// at the center and its arrowhead lands on the conclusion's disc
		// edge. Single-premise arguments arrive here as ordinary
		// proposition→proposition edges and draw exactly like any arrow.
		const { pairs, bundled } = this.bridges ??= topicBridges(data.clusters, data.edges, visible);
		this.overview = [];
		if (pairs.length) {
			const centers = new Map(this.regionMeta.filter(r => r.level === "leaf").map(r => [r.id, r]));
			for (const { from, to, count } of pairs) {
				const a = centers.get(from), b = centers.get(to);
				if (!a || !b) continue;
				const tier = Math.min(3, Math.floor(Math.log2(count)));
				const path = this.overview[tier] ??= new Path2D();
				path.moveTo(a.cx, a.cy);
				path.lineTo(b.cx, b.cy);
			}
		}
		const arrowLen = settings.arrowLength;
		for (const e of data.edges) {
			if (!isVisible(e.from) || !isVisible(e.to)) continue;
			const a = this.nodeById.get(e.from);
			const b = this.nodeById.get(e.to);
			if (!a || !b) continue;
			const intoImp = isImpNodeId(e.to);
			const outOfImp = isImpNodeId(e.from);
			const g = arrowGeometry(a, b, outOfImp ? 0 : nodeR, intoImp ? 0 : nodeR, arrowLen);
			if (!g) continue;
			const layer = front?.members.has(e.from) && front.members.has(e.to) ? front : base;
			const paths = bundled.has(e) ? (layer.bridges ??= edgePaths()) : layer.local;
			if (e.relation) {
				const line = paths.related ??= new Path2D();
				line.moveTo(a.x, a.y);
				line.lineTo(b.x, b.y);
				continue;
			}
			const { heads } = paths;
			const shafts = e.inferred ? (paths.inferred ??= new Path2D()) : paths.solid;
			shafts.moveTo(g.shaftFrom.x, g.shaftFrom.y);
			if (intoImp) {
				// toRadius 0 put the tip AT the imp node's center: the
				// headless shaft terminates there (no head triangle).
				shafts.lineTo(g.tip.x, g.tip.y);
			} else {
				shafts.lineTo(g.shaftTo.x, g.shaftTo.y);
				heads.moveTo(g.tip.x, g.tip.y);
				heads.lineTo(g.left.x, g.left.y);
				heads.lineTo(g.right.x, g.right.y);
				heads.closePath();
			}
		}
		// Cluster regions are NOT built here: they rasterize into their own
		// low-res bitmap (see buildRegions), on their own rebuild schedule
		// (live-sim frames skip 2 of 3 rebuilds and blit the last bitmap).
	}

	/** (Re)create the live sim from data.nodes at their current
	 *  positions + the current physics tuning. Called by setData and
	 *  setPhysicsTuning. */
	private buildSim(): void {
		const data = this.data;
		if (!data || data.nodes.length === 0) {
			this.sim = null;
			this.simById = new Map();
			return;
		}
		const t = this.physicsTuning;
		this.sim = createGraphSimulation(data.nodes, data.edges, {
			logicalEdges: data.logicalEdges,
			impLinks: data.impLinks,
			gravity: { x: this.simCenter.x, y: this.simCenter.y, strength: t.gravity },
			alphaDecay: LIVE_ALPHA_DECAY,
			velocityDecay: t.velocityDecay,
			chargeStrength: t.chargeStrength,
			linkStrength: t.linkStrength,
			linkDistance: t.linkDistance,
			clusterPull:
				data.clusters.length > 0 ? { clusters: data.clusters, strength: t.clusterPull } : undefined,
			depthAnchor:
				t.depthMode === "off"
					? undefined
					: {
							mode: t.depthMode,
							strength: t.depthStrength,
							spacing: t.depthSpacing,
							baseRadius: t.depthBaseRadius,
							center: this.simCenter,
						},
		});
		this.simById = new Map(data.nodes.map((n) => [n.id, n as LayoutNode]));
		// Hygiene (2026-09-23 fix wave): a fresh sim starts at alpha 1 and
		// never decays while stopped — so the first post-rebuild drag would
		// re-anneal the whole graph at full strength (alphaTarget(0.3)
		// glides DOWN from 1 instead of gently up from rest). Initialize at
		// the settle floor so first-drag behavior matches steady-state
		// drags. setPhysicsTuning still rehearses its explicit alpha(1)
		// when a full re-anneal IS the point.
		this.sim.alpha(SIM_SETTLE_ALPHA);
	}

	/** Rasterize cluster regions into the low-res world-space bitmap.
	 *  Runs on data/visibility/settings changes at rest, and every
	 *  REGION_EVERY-th frame while the live sim moves nodes (the in-between
	 *  frames blit the previous bitmap — one sim step of staleness at
	 *  120fps is invisible). Positions come straight from data.nodes. */
	private buildRegions(): void {
		const data = this.data;
		if (!data || data.clusters.length === 0) {
			this.regionCanvas = null;
			this.regionRect = null;
			this.regionMeta = [];
			return;
		}
		const visible = this.visible;
		const isVisible = (id: string): boolean => !visible || visible.has(id);

		const tuning = this.regionTuning;
		// Dilation is WORLD units (the 2026-09-15 pivot) — the region stroke
		// half-width comes straight from the setting, no kFit.

		// World rect over VISIBLE cluster members (regions cover members
		// and their intra-cluster edges — nothing else).
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const c of data.clusters) {
			for (const id of c.members) {
				if (!isVisible(id)) continue;
				const n = this.nodeById.get(id);
				if (!n) continue;
				if (n.x < minX) minX = n.x;
				if (n.x > maxX) maxX = n.x;
				if (n.y < minY) minY = n.y;
				if (n.y > maxY) maxY = n.y;
			}
		}
		if (minX > maxX) {
			this.regionCanvas = null;
			this.regionRect = null;
			this.regionMeta = [];
			return;
		}

		// Which cluster is a node in (for intra-cluster edges)?
		const clusterOf = new Map<string, number>();
		data.clusters.forEach((c, i) => {
			for (const id of c.members) clusterOf.set(id, i);
		});

		// Headings are independent of the optional region bitmap.
		this.regionMeta = graphHeadings(data.clusters, this.nodeById, visible);

		// Wrap the region labels ONCE per geometry build, at their
		// SCREEN-fixed size (viewer-relative labels — this px size is what
		// lands on screen at any zoom, so the wrap never goes stale mid-
		// camera-move). Session names are short; file paths are not (wave
		// 7) — the cap + ellipsis keeps the footprint bounded.
		const settings = this.settings;
		if (settings) {
			const ctx = this.ctx;
			const prevFont = ctx.font;
			ctx.font = `${LABEL_WEIGHT} ${settings.clusterLabelSize}px ${data.fontFamily}`;
			for (const rm of this.regionMeta) {
				rm.lines = rm.label
					? regionLines(rm.label, rm.subjectTitle, REGION_LABEL_MAX_WIDTH, REGION_LABEL_MAX_LINES, (s) => ctx.measureText(s).width, rm.parent)
					: null;
			}
			ctx.font = prevFont;
		}

		// THE off switch (user 2026-09-15): compute is skipped, not just
		// paint hidden — no splat, no blur, no readback, no bitmap, no
		// blit. Everything below this return is the bitmap path.
		if (!tuning.enabled) {
			this.regionCanvas = null;
			this.regionRect = null;
			return;
		}

		// Bitmap sizing: longest world span maps to `bitmap` px. The rect
		// is padded by the stroke half-width (dilation) plus the blur
		// reach so nothing clips at the bitmap edge.
		//
		// The blur reach is WORLD units (the 2026-09-15 pivot's last step):
		// tuning.blur IS the world reach, canonical like dilation — it no
		// longer scales with the graph's span (the old blurW = blur ×
		// span/bitmap read 6× softer on a 338-node graph than on a
		// 13-node one). This also makes the 2026-09-14 search-collapse fix
		// structural: a world-unit blur cannot be coupled to any cell, so
		// the old `cellRef` anchor is gone.
		const dilationW = tuning.dilation;
		const blurW = tuning.blur;
		const padWorld = dilationW + blurW * 2;
		// Cell floor: a single visible node (span 0) zeroed the cell and
		// blew the bitmap dims to Infinity (getImageData TypeError). The
		// floor is the padded rect's own reach, so dims stay finite (long
		// side ≤ bitmap · (1 + span/2·pad)) however tight the search.
		const spanNow = Math.max(maxX - minX, maxY - minY);
		const cell = Math.max(spanNow, padWorld * 2) / tuning.bitmap;
		minX -= padWorld;
		minY -= padWorld;
		maxX += padWorld;
		maxY += padWorld;
		const spanX = maxX - minX;
		const spanY = maxY - minY;
		const bw = Math.max(1, Math.ceil(spanX / cell));
		const bh = Math.max(1, Math.ceil(spanY / cell));
		let rc = this.regionCanvas;
		if (!rc) {
			rc = document.createElement("canvas");
			this.regionCanvas = rc;
		}
		if (rc.width !== bw || rc.height !== bh) {
			rc.width = bw;
			rc.height = bh; // also clears
		}
		// willReadFrequently: the blur step getImageData/putImageData every
		// rebuild — Chrome keeps this canvas on the CPU instead of GPU-
		// shuttling it.
		const rctx = rc.getContext("2d", { willReadFrequently: true });
		if (!rctx) return;
		rctx.clearRect(0, 0, bw, bh);
		rctx.lineCap = "round";
		rctx.lineWidth = (dilationW * 2) / cell;

		// The region IS the dilated skeleton: intra-cluster edges as
		// round-cap strokes (Minkowski dilation). NO blanket per-node discs
		// — they double-counted where nodes sit on edges (user-identified
		// hot spots, when clusters were edge-based).
		data.clusters.forEach((cluster, ci) => {
			const hue = clusterHue(cluster.subjectId ?? cluster.subjectTitle ?? cluster.id);
			// Full-opacity strokes: alpha is applied ONCE at the very end
			// (dilate at 1 → blur → scale by edgeAlpha). Baking per-stroke
			// alpha in here made source-over stacking ACCUMULATE it — an
			// orphan disc overlapping anything read as a darker double-
			// counted spot (user report 2026-09-14). At alpha 1 the alpha
			// channel is a pure coverage indicator: overlaps of any count
			// contribute exactly 1.0.
			rctx.strokeStyle = `hsla(${hue}, 65%, ${data.colors.clusterLightness.ring}%, 1)`;
			rctx.beginPath();
			// Endpoints actually covered by a stroke's round caps.
			const touched = new Set<string>();
			for (const e of data.edges) {
				if (clusterOf.get(e.from) !== ci) continue;
				if (clusterOf.get(e.to) !== ci) continue;
				// Search filter: stroke only fully-visible edges. Invisible-node
				// segments still stroked into the (visible-only) bitmap cut
				// diagonal hue streaks across other clusters' regions (user-
				// reported 2026-09-14) — rect, discs, and anchors already filter.
				if (!isVisible(e.from) || !isVisible(e.to)) continue;
				const a = this.nodeById.get(e.from);
				const b = this.nodeById.get(e.to);
				if (!a || !b) continue;
				rctx.moveTo((a.x - minX) / cell, (a.y - minY) / cell);
				rctx.lineTo((b.x - minX) / cell, (b.y - minY) / cell);
				touched.add(e.from);
				touched.add(e.to);
			}
			rctx.stroke();

			// Member discs for the SEMANTIC era (DECIDED 2026-09-13): clusters
			// are now topics by meaning, and many members (orphans, isolated
			// micro-topics) share NO intra-cluster edge with anyone — edge
			// strokes alone left them completely uncolored. A disc (same
			// radius as a round cap = dilation) covers exactly the members no
			// stroke reached: every member is painted by its edges' caps OR
			// one disc, never both — the no-double-counting rule survives.
			rctx.fillStyle = `hsla(${hue}, 65%, ${data.colors.clusterLightness.ring}%, 1)`;
			const discR = dilationW / cell;
			for (const id of cluster.members) {
				if (touched.has(id) || !isVisible(id)) continue;
				const n = this.nodeById.get(id);
				if (!n) continue;
				rctx.beginPath();
				rctx.arc((n.x - minX) / cell, (n.y - minY) / cell, discR, 0, Math.PI * 2);
				rctx.fill();
			}
		});

		// Premultiply before filtering so the tint survives transparent
		// edges. Keep one pixel of softness at low resolutions unless
		// blur was explicitly turned off.
		{
			const blurPx = tuning.blur > 0 ? Math.max(1, Math.round(blurW / cell)) : 0;
			const img = rctx.getImageData(0, 0, bw, bh);
			const n = bw * bh * 4;
			const a = new Float32Array(n);
			for (let i = 0; i < n; i += 4) {
				const alpha = img.data[i + 3]! / 255;
				a[i] = img.data[i]! * alpha;
				a[i + 1] = img.data[i + 1]! * alpha;
				a[i + 2] = img.data[i + 2]! * alpha;
				a[i + 3] = img.data[i + 3]!;
			}
			const b = new Float32Array(n);
			const tmp = new Float32Array(n); // scratch inside each round only
			// Two short passes preserve the shape of the ridge. The last,
			// wider pass supplies its soft ambient tint. Reuse both buffers.
			const ridge = blurPx ? Math.max(1, Math.round(blurPx * 0.19)) : 0;
			boxBlurRound(a, tmp, b, bw, bh, ridge);
			boxBlurRound(b, tmp, a, bw, bh, ridge);
			boxBlurRound(a, tmp, b, bw, bh, blurPx);
			// Coverage rising towards the bottom right catches light from
			// the upper left. Sample in world units so lighting tracks zoom.
			const step = Math.max(1, ridge);
			const offset = step * (bw + 1) * 4;
			for (let y = 0, i = 0; y < bh; y++) {
				for (let x = 0; x < bw; x++, i += 4) {
					const alpha = b[i + 3]!;
					if (alpha <= 0) {
						img.data[i] = img.data[i + 1] = img.data[i + 2] = img.data[i + 3] = 0;
						continue;
					}
					const nw = x >= step && y >= step ? a[i + 3 - offset]! : 0;
					const se = x + step < bw && y + step < bh ? a[i + 3 + offset]! : 0;
					// Shade the unpremultiplied tint, then apply opacity once
					// to the mixture of ridge and ambient coverage.
					const light = (se - nw) / (se + nw + 30);
					const gain = (1 - Math.abs(light)) * 255 / alpha;
					const highlight = Math.max(0, light) * 255;
					img.data[i] = b[i]! * gain + highlight;
					img.data[i + 1] = b[i + 1]! * gain + highlight;
					img.data[i + 2] = b[i + 2]! * gain + highlight;
					img.data[i + 3] = Math.round((0.38 * alpha + 0.62 * a[i + 3]!) * tuning.edgeAlpha);
				}
			}
			rctx.putImageData(img, 0, 0);
		}
		this.regionRect = { minX, minY, w: spanX, h: spanY };
	}

	/** World-space geometry and screen-space text share one camera. */
	private draw(): void {
		this.dirty = false;
		const data = this.data;
		const settings = this.settings;
		if (!data || !settings) return;
		const w = this.canvas.clientWidth;
		const h = this.canvas.clientHeight;
		const dpr = window.devicePixelRatio || 1;
		const ctx = this.ctx;

		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);

		this.frameCount++;
		// Regions: rebuild on stale geometry at rest; during the live sim,
		// every REGION_EVERY-th frame (others blit the last bitmap).
		if (
			this.regionBuiltVersion !== this.geoVersion &&
			(!(this.simActive || this.regroup) || this.frameCount % REGION_EVERY === 0)
		) {
			this.buildRegions();
			this.regionBuiltVersion = this.geoVersion;
		}
		if (this.builtVersion !== this.geoVersion) this.buildGeometry();

		const { x: tx, y: ty, k } = this.transform;
		// THE camera: one transform, then everything is world coordinates.
		ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * tx, dpr * ty);

		const ratio = zoomRatioOf(this.kFit, k);
		const headings = settings.clusterLabels ? this.regionMeta : [];
		const subjects = headings.filter(r => r.level === "subject");
		const levels = headingLevels(ratio, settings.labelZoom,
			subjects.some(r => r.hasTopics) ? subjects.length : 0,
			headings.some(r => r.level === "parent"), this.kFit);
		const nodeAlpha = levels.nodes;
		const nodeR = settings.nodeSize;
		const glowOuter = Math.max(nodeR * GLOW_SCALE, nodeR + 7 / k);

		if (this.regionCanvas && this.regionRect) {
			const { minX, minY, w, h } = this.regionRect;
			ctx.imageSmoothingEnabled = true;
			ctx.drawImage(this.regionCanvas, minX, minY, w, h);
		}

		// Connections sit behind the discs. Fade unrelated paths together,
		// keeping dashed inferences and multi-premise junctions intact.
		const focus = this.front ? this.focusFade : 0;
		const active = this.front && this.focusId ? this.nodeById.get(this.focusId) : null;
		const drawEdges = (layer: ReturnType<typeof edgePaths>, alpha: number) => {
			if (alpha <= 0) return;
			ctx.globalAlpha = alpha;
			ctx.stroke(layer.solid);
			if (layer.related) {
				ctx.setLineDash([1 / k, 4 / k]);
				ctx.stroke(layer.related);
				ctx.setLineDash([]);
			}
			if (layer.inferred) {
				ctx.setLineDash([5 / k, 4 / k]);
				ctx.stroke(layer.inferred);
				ctx.setLineDash([]);
			}
			ctx.fill(layer.heads);
		};
		if (settings.edgeWidth > 0) {
			ctx.strokeStyle = ctx.fillStyle = data.colors.edge;
			ctx.lineCap = "round";
			const edgeAlpha = 0.68 + 0.22 * nodeAlpha;
			const overview = this.overview.length ? (1 - nodeAlpha) * (1 - focus) : 0;
			if (overview > 0) this.overview.forEach((path, tier) => {
				ctx.globalAlpha = overview * (0.25 + 0.13 * tier);
				ctx.lineWidth = settings.edgeWidth * (1 + 0.5 * tier) / k;
				ctx.stroke(path);
			});
			ctx.lineWidth = settings.edgeWidth / k;
			const background = edgeAlpha * (1 - 0.68 * focus);
			drawEdges(this.base.local, background * (1 - 0.4 * overview));
			if (this.base.bridges) drawEdges(this.base.bridges, background * nodeAlpha);
			if (this.front) {
				ctx.lineWidth *= 1 + 0.45 * focus;
				const foreground = edgeAlpha + (1 - edgeAlpha) * focus;
				drawEdges(this.front.local, foreground * (1 - 0.4 * overview));
				if (this.front.bridges) drawEdges(this.front.bridges, foreground * (1 - overview));
			}
		}

		const detail = clamp01((nodeR * k - 3) / 5);
		const drawNodes = (layer: typeof this.base, alpha: number) => {
			if (detail) {
				ctx.save();
				ctx.translate(0, Math.min(3 / k, nodeR * 0.24));
				ctx.fillStyle = "#000";
				ctx.globalAlpha = 0.19 * detail * alpha;
				ctx.fill(layer.nodes);
				ctx.restore();
			}
			ctx.globalAlpha = alpha;
			ctx.fillStyle = data.colors.node;
			ctx.fill(layer.nodes);
		};
		drawNodes(this.base, 1 - 0.57 * focus);
		if (this.front) drawNodes(this.front, 1);
		// Directional light only on discs large enough to resolve it.
		if (detail) {
			for (const { id, x, y } of data.nodes) {
				if (isImpNodeId(id) || (this.visible && !this.visible.has(id))) continue;
				if (tx + k * (x + nodeR) < 0 || tx + k * (x - nodeR) > w ||
					ty + k * (y + nodeR) < 0 || ty + k * (y - nodeR) > h) continue;
				const light = ctx.createRadialGradient(x - nodeR * 0.32, y - nodeR * 0.4, 0, x, y, nodeR);
				light.addColorStop(0, "rgba(255,255,255,0.32)");
				light.addColorStop(0.55, "rgba(255,255,255,0)");
				light.addColorStop(1, "rgba(0,0,0,0.24)");
				ctx.fillStyle = light;
				ctx.globalAlpha = detail * (this.front?.members.has(id) ? 1 : 1 - focus);
				ctx.beginPath();
				ctx.arc(x, y, nodeR, 0, Math.PI * 2);
				ctx.fill();
			}
		}
		ctx.globalAlpha = 1;

		if (active) {
			const { x, y } = active;
			const glow = ctx.createRadialGradient(x, y, nodeR, x, y, glowOuter);
			glow.addColorStop(0, rgbaFromHex(data.colors.node, GLOW_ALPHA * focus));
			glow.addColorStop(1, rgbaFromHex(data.colors.node, 0));
			ctx.fillStyle = glow;
			ctx.beginPath();
			ctx.arc(x, y, glowOuter, 0, Math.PI * 2);
			ctx.arc(x, y, nodeR, 0, Math.PI * 2, true);
			ctx.fill("evenodd");
			ctx.beginPath();
			ctx.arc(x, y, nodeR + 3 / k, 0, Math.PI * 2);
			ctx.lineWidth = 1 / k;
			ctx.strokeStyle = rgbaFromHex(data.colors.node, 0.85 * focus);
			ctx.stroke();
		}

		ctx.save();
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.textAlign = "center";
		ctx.lineJoin = "round";
		if (data.colors.background) ctx.strokeStyle = data.colors.background;
		// Reserve headings first. Neither hover nor a fading node label
		// can change the position of a title or its neighbours.
		const titles: LabelBox[] = [];
		if (headings.length && nodeAlpha < 0.99) {
			ctx.textBaseline = "middle";
			ctx.lineWidth = 4;
			for (const rm of headings) {
				if (!rm.lines) continue;
				let opacity = 1 - nodeAlpha;
				if (rm.level === "leaf") {
					if (rm.parent) opacity = levels.nested;
					else if (rm.subjectTitle) opacity = levels.leaf;
				} else if (rm.hasTopics) opacity = levels[rm.level];
				if (opacity < 0.02) continue;
				const x = tx + k * rm.cx, cy = ty + k * rm.cy;
				if (x < 0 || x > w || cy < 0 || cy > h) continue;
				const omitSubject = subjects.length === 1 && rm.subjectTitle && !rm.parent;
				const lines = omitSubject ? rm.lines.slice(1) : rm.lines;
				const fontSize = settings.clusterLabelSize * (rm.level === "subject" ? 1.4 : rm.level === "parent" ? 1.1 : 1);
				const lineH = fontSize * REGION_LABEL_LINE_HEIGHT;
				ctx.font = `${rm.level === "leaf" ? LABEL_WEIGHT : "600"} ${fontSize}px ${data.fontFamily}`;
				rm.width ??= Math.max(...lines.map(line => ctx.measureText(line).width));
				const pos = placeLabel(titles, {
					x, y: cy, w: rm.width + 16, h: lineH * lines.length + 8,
				}, w, h, true);
				if (!pos) continue;
				const related = this.front?.headings?.[rm.level] === rm.id;
				ctx.globalAlpha = opacity * (related ? 1 : 1 - 0.42 * focus);
				ctx.fillStyle = `hsl(${rm.hue}, 55%, ${data.colors.clusterLightness.label}%)`;
				const y = pos.y - (lines.length - 1) * lineH / 2;
				for (const [i, line] of lines.entries()) {
					ctx.save();
					if (i === 0 && (rm.parent || (rm.subjectTitle && !omitSubject))) {
						ctx.font = `${LABEL_WEIGHT} ${Math.max(12, fontSize * 0.8)}px ${data.fontFamily}`;
					}
					if (data.colors.background) ctx.strokeText(line, pos.x, y + i * lineH + 0.8);
					ctx.fillText(line, pos.x, y + i * lineH);
					ctx.restore();
				}
			}
		}

		if (nodeAlpha > 0.01 || active) {
			const size = Math.min(24, Math.max(12, settings.labelSize * k));
			const pitch = size * LABEL_LINE_HEIGHT;
			ctx.font = `${LABEL_WEIGHT} ${size}px ${data.fontFamily}`;
			ctx.textBaseline = "top";
			ctx.lineWidth = 3;
			const placed: LabelBox[] = [];
			const drawName = (node: CanvasNode) => {
				let x = tx + k * node.x;
				const center = ty + k * node.y;
				const gap = k * nodeR + Math.max(7, LABEL_GAP * k);
				let y = center + gap;
				if (x < 0 || x > w || center < 0 || center > h || isImpNodeId(node.id) || (this.visible && !this.visible.has(node.id))) return;
				let name = this.labelLines.get(node.id);
				if (!name) {
					ctx.save();
					ctx.font = `${LABEL_WEIGHT} ${LABEL_SIZE}px ${data.fontFamily}`;
					const lines = wrapLabel(ctx, node.label, LABEL_MAX_WIDTH);
					name = { lines, width: Math.max(0, ...lines.map(line => ctx.measureText(line).width)) };
					this.labelLines.set(node.id, name);
					ctx.restore();
				}
				const height = pitch * name.lines.length;
				const width = name.width * size / LABEL_SIZE + 8;
				const isActive = node === active;
				if (isActive) x = Math.max(width / 2, Math.min(w - width / 2, x));
				const box = { x, y: y + height / 2, w: width, h: height + 4 };
				// Only the transient name may change sides. Keep detailed
				// labels on their usual baseline even when they gain focus.
				if (isActive && nodeAlpha < 0.01) {
					const above = { ...box, y: 2 * center - box.y };
					if (preferAbove(box, above, titles, h)) {
						box.y = above.y;
						y = box.y - height / 2;
					}
				}
				// Where titles and names share space, delay the incoming
				// text smoothly instead of switching on at a threshold.
				const alpha = !isActive && titles.some(title => overlapsLabel(title, box))
					? nodeAlpha ** 3 : nodeAlpha;
				if (!placeLabel(placed, box, w, h)) return;
				const related = this.front?.members.has(node.id);
				ctx.globalAlpha = isActive ? Math.max(alpha, focus) : alpha * (related ? 1 : 1 - 0.22 * focus);
				ctx.fillStyle = related ? data.colors.hoverText : data.colors.label;
				for (const [i, line] of name.lines.entries()) {
					if (data.colors.background) ctx.strokeText(line, x, y + i * pitch);
					ctx.fillText(line, x, y + i * pitch);
				}
			};
			if (active) drawName(active);
			if (nodeAlpha > 0.01) {
				for (const node of data.nodes) if (node !== active) drawName(node);
			}
		}
		ctx.restore();
	}
}
