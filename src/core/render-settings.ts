/** Shared display settings for the graph, settings panel and server store. */
export interface GraphRenderSettings {
	/** Older files used screen pixels at fit zoom for the four world sizes. */
	sizeUnits: "world";
	nodeSize: number;
	edgeWidth: number;
	arrowLength: number;
	/** Label visibility threshold in camera ratios (1 = fit). */
	labelZoom: number;
	labelSize: number;
	/** Headings are independent of the region tints. */
	clusterLabels: boolean;
	clusterLabelSize: number;
	regions: RegionTuning;
}

export interface RegionTuning {
	/** Radius in world units. */
	dilation: number;
	/** Softness of the region boundary. */
	blur: number;
	/** Intensity of the region tint. */
	edgeAlpha: number;
	enabled: boolean;
}

// Each slider has eleven stops, with its default at position 50.
const DEFAULT_STOP = 5;
export const NODE_SIZE_LADDER = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12] as const;
export const EDGE_WIDTH_LADDER = [0.1, 0.2, 0.4, 0.6, 0.8, 1, 1.5, 2, 3, 4, 6] as const;
export const ARROW_LENGTH_LADDER = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12] as const;
export const LABEL_SIZE_LADDER = [0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16] as const;
export const CLUSTER_LABEL_SIZE_LADDER = [7, 8, 9, 10, 12, 14, 16, 18, 20, 24, 28] as const;
export const LABEL_ZOOM_LADDER = [0.125, 0.175, 0.25, 0.35, 0.45, 0.5, 0.75, 1, 1.5, 2, 3] as const;
export const REGION_DILATION_LADDER = [4, 6, 9, 12, 16, 20, 22, 24, 26, 28, 30] as const;
export const REGION_BLUR_LADDER = [10, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120] as const;
export const REGION_EDGE_ALPHA_LADDER = [0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.4, 0.6, 0.8, 1] as const;

export const DEFAULT_REGION_TUNING: RegionTuning = {
	dilation: REGION_DILATION_LADDER[DEFAULT_STOP],
	blur: REGION_BLUR_LADDER[DEFAULT_STOP],
	edgeAlpha: REGION_EDGE_ALPHA_LADDER[DEFAULT_STOP],
	enabled: true,
};

export const DEFAULT_RENDER_SETTINGS: GraphRenderSettings = {
	sizeUnits: "world",
	nodeSize: NODE_SIZE_LADDER[DEFAULT_STOP],
	edgeWidth: EDGE_WIDTH_LADDER[DEFAULT_STOP],
	arrowLength: ARROW_LENGTH_LADDER[DEFAULT_STOP],
	labelZoom: LABEL_ZOOM_LADDER[DEFAULT_STOP],
	labelSize: LABEL_SIZE_LADDER[DEFAULT_STOP],
	clusterLabels: true,
	clusterLabelSize: CLUSTER_LABEL_SIZE_LADDER[DEFAULT_STOP],
	regions: DEFAULT_REGION_TUNING,
};

/** Choose the nearest stop, preferring the lower value on a tie. */
export function ladderIndex(value: number, ladder: readonly number[]): number {
	const last = ladder.length - 1;
	if (value >= ladder[last]!) return last;
	let best = 0;
	for (let i = 1; i < ladder.length; i++) {
		if (Math.abs(ladder[i]! - value) < Math.abs(ladder[best]! - value)) best = i;
	}
	return best;
}

export function snapToLadder(value: number, ladder: readonly number[]): number {
	return ladder[ladderIndex(value, ladder)]!;
}

export function toLadderPosition(value: number, ladder: readonly number[]): number {
	return ladderIndex(value, ladder) * 10;
}

export function fromLadderPosition(position: number, ladder: readonly number[]): number {
	const i = Math.min(Math.max(Math.round(position / 10), 0), ladder.length - 1);
	return ladder[i]!;
}

/** Preserve the display scale of existing settings, where a ratio of 0.5 reads 1×. */
export function labelZoomDisplay(labelZoom: number): string {
	const v = Math.round((labelZoom / 0.5) * 100) / 100;
	return `${v}×`;
}

function setting(value: unknown, ladder: readonly number[]): number {
	return typeof value === "number" && Number.isFinite(value) ? snapToLadder(value, ladder) : ladder[DEFAULT_STOP]!;
}

export function sanitizeRegionTuning(input: Partial<RegionTuning> | null | undefined): RegionTuning {
	return {
		dilation: setting(input?.dilation, REGION_DILATION_LADDER),
		blur: setting(input?.blur, REGION_BLUR_LADDER),
		edgeAlpha: setting(input?.edgeAlpha, REGION_EDGE_ALPHA_LADDER),
		enabled: typeof input?.enabled === "boolean" ? input.enabled : DEFAULT_REGION_TUNING.enabled,
	};
}

/** Read only supported fields. A pre-world file loses just its four incompatible sizes. */
export function sanitizeRenderSettings(raw: unknown): GraphRenderSettings {
	const r = (raw ?? {}) as Partial<GraphRenderSettings>;
	const world = r.sizeUnits === "world";
	const sizes = world ? r : DEFAULT_RENDER_SETTINGS;
	const regions = sanitizeRegionTuning(r.regions);
	if (!world) regions.dilation = DEFAULT_REGION_TUNING.dilation;
	return {
		sizeUnits: "world",
		nodeSize: setting(sizes.nodeSize, NODE_SIZE_LADDER),
		edgeWidth: setting(r.edgeWidth, EDGE_WIDTH_LADDER),
		arrowLength: setting(sizes.arrowLength, ARROW_LENGTH_LADDER),
		labelZoom: setting(r.labelZoom, LABEL_ZOOM_LADDER),
		labelSize: setting(sizes.labelSize, LABEL_SIZE_LADDER),
		clusterLabels: typeof r.clusterLabels === "boolean" ? r.clusterLabels : DEFAULT_RENDER_SETTINGS.clusterLabels,
		clusterLabelSize: setting(r.clusterLabelSize, CLUSTER_LABEL_SIZE_LADDER),
		regions,
	};
}
