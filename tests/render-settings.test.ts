/**
 * Tests for src/core/render-settings.ts — the shared settings contract
 * (shape, defaults, sanitizer, ladder/slider mapping). Pure module, pure
 * tests: whatever JSON arrives from disk or the network goes through
 * sanitizeRenderSettings and must come out valid, never throw.
 */

import assert from "node:assert/strict";
import { describe, it as test } from "node:test";
import {
	ARROW_LENGTH_LADDER,
	CLUSTER_LABEL_SIZE_LADDER,
	DEFAULT_REGION_TUNING,
	DEFAULT_RENDER_SETTINGS,
	EDGE_WIDTH_LADDER,
	LABEL_SIZE_LADDER,
	LABEL_ZOOM_LADDER,
	NODE_SIZE_LADDER,
	REGION_BLUR_LADDER,
	REGION_DILATION_LADDER,
	REGION_EDGE_ALPHA_LADDER,
	fromLadderPosition,
	labelZoomDisplay,
	ladderIndex,
	sanitizeRegionTuning,
	sanitizeRenderSettings,
	snapToLadder,
	toLadderPosition,
} from "../src/core/render-settings.ts";

describe("sanitizeRenderSettings", () => {
	test("garbage in → full defaults out", () => {
		assert.deepEqual(sanitizeRenderSettings(null), DEFAULT_RENDER_SETTINGS);
		assert.deepEqual(sanitizeRenderSettings(undefined), DEFAULT_RENDER_SETTINGS);
		assert.deepEqual(sanitizeRenderSettings("junk"), DEFAULT_RENDER_SETTINGS);
		assert.deepEqual(sanitizeRenderSettings(42), DEFAULT_RENDER_SETTINGS);
	});

	test("partial input → defaults fill the gaps", () => {
		const s = sanitizeRenderSettings({ sizeUnits: "world", nodeSize: 6 });
		assert.equal(s.nodeSize, 6);
		assert.equal(s.edgeWidth, DEFAULT_RENDER_SETTINGS.edgeWidth);
		assert.equal(s.labelSize, DEFAULT_RENDER_SETTINGS.labelSize);
		assert.equal(s.labelZoom, DEFAULT_RENDER_SETTINGS.labelZoom);
		assert.equal(s.clusterLabels, DEFAULT_RENDER_SETTINGS.clusterLabels);
		assert.equal(s.clusterLabelSize, DEFAULT_RENDER_SETTINGS.clusterLabelSize); // old files → 14
	});

	test("out-of-range values snap to ladder ends; wrong types reset", () => {
		const s = sanitizeRenderSettings({
			sizeUnits: "world",
			nodeSize: 999,
			edgeWidth: 0,
			arrowLength: -5,
			labelZoom: 100,
			labelSize: "big" as unknown as number,
			clusterLabels: "yes" as unknown as boolean,
			clusterLabelSize: "huge" as unknown as number,
		});
		assert.equal(s.nodeSize, NODE_SIZE_LADDER[NODE_SIZE_LADDER.length - 1]); // snapped to the ladder top
		assert.equal(s.edgeWidth, EDGE_WIDTH_LADDER[0]); // snapped to the ladder floor
		assert.equal(s.arrowLength, ARROW_LENGTH_LADDER[0]);
		assert.equal(s.labelZoom, LABEL_ZOOM_LADDER[LABEL_ZOOM_LADDER.length - 1]);
		assert.equal(s.labelSize, DEFAULT_RENDER_SETTINGS.labelSize); // NaN-safe reset
		assert.equal(s.clusterLabels, DEFAULT_RENDER_SETTINGS.clusterLabels);
		assert.equal(s.clusterLabelSize, DEFAULT_RENDER_SETTINGS.clusterLabelSize); // NaN-safe reset
	});

	test("the ladder law: any finite value snaps to the nearest stop", () => {
		// Stored artifacts like 2.18137...977 (px-at-fit survivors) become
		// nice numbers; nothing non-finite ever enters a file.
		assert.equal(snapToLadder(2.18, NODE_SIZE_LADDER), 2);
		assert.equal(snapToLadder(3.9, NODE_SIZE_LADDER), 4);
		assert.equal(snapToLadder(0.63, NODE_SIZE_LADDER), 0.75); // 0.63 is nearer 0.75 than 0.5
		// Ties break low (deterministic, and the lower stop is the
		// conservative direction for every knob).
		assert.equal(snapToLadder(1.25, NODE_SIZE_LADDER), 1);
		// The display cluster-label ladder snaps too.
		assert.equal(sanitizeRenderSettings({ sizeUnits: "world", clusterLabelSize: 21 }).clusterLabelSize, 20);
	});

	test("clusterLabelSize snaps to its own ladder", () => {
		// Default 14 is a stop (index 5) → dead-center slider.
		assert.equal(DEFAULT_RENDER_SETTINGS.clusterLabelSize, CLUSTER_LABEL_SIZE_LADDER[ladderIndex(14, CLUSTER_LABEL_SIZE_LADDER)]);
		const s = sanitizeRenderSettings({ sizeUnits: "world", clusterLabelSize: 999 });
		assert.equal(s.clusterLabelSize, CLUSTER_LABEL_SIZE_LADDER[CLUSTER_LABEL_SIZE_LADDER.length - 1]);
		const s2 = sanitizeRenderSettings({ sizeUnits: "world", clusterLabelSize: 1 });
		assert.equal(s2.clusterLabelSize, CLUSTER_LABEL_SIZE_LADDER[0]);
	});

	test("the low ends accept small sizes (ladder floors)", () => {
		const s = sanitizeRenderSettings({ sizeUnits: "world", nodeSize: 0.3, edgeWidth: 0.1, arrowLength: 0.2, labelSize: 0.3 });
		assert.deepEqual(
			{ nodeSize: s.nodeSize, edgeWidth: s.edgeWidth, arrowLength: s.arrowLength, labelSize: s.labelSize },
			{ nodeSize: 0.25, edgeWidth: 0.1, arrowLength: 0.25, labelSize: 0.5 }, // snapped to the ladder floors
		);
	});

	test("a fully valid object passes through unchanged", () => {
		const valid = {
			sizeUnits: "world",
			nodeSize: 4,
			edgeWidth: 2,
			arrowLength: 3,
			labelZoom: 2,
			labelSize: 4,
			clusterLabels: false,
			clusterLabelSize: 20,
			regions: DEFAULT_REGION_TUNING,
		};
		assert.deepEqual(sanitizeRenderSettings(valid), valid); // every value a ladder member
	});

	test("retired renderer fields drop without changing current display settings", () => {
		const regions = { dilation: 30, blur: 50, edgeAlpha: 0.4, enabled: false };
		const clean = sanitizeRenderSettings({
			sizeUnits: "world", nodeSize: 4, clusterLabels: false,
			physics: { linkStrength: 2, depthMode: "vertical" },
			regions: { ...regions, bitmap: 512 },
			showSupports: false, supportsWidth: 0.9,
		});
		assert.deepEqual(clean, { ...DEFAULT_RENDER_SETTINGS, nodeSize: 4, clusterLabels: false, regions });
	});

	test("flat legacy settings get region defaults", () => {
		const s = sanitizeRenderSettings({ nodeSize: 4, edgeWidth: 1, arrowLength: 5, labelZoom: 0.5, clusterLabels: true });
		assert.deepEqual(s.regions, DEFAULT_REGION_TUNING);
		assert.equal(s.nodeSize, DEFAULT_RENDER_SETTINGS.nodeSize); // legacy sizes reset
		assert.equal(s.edgeWidth, 1);
		assert.equal(s.labelZoom, 0.5);
	});

	test("pre-world files reset only the four incompatible sizes", () => {
		const s = sanitizeRenderSettings({
			nodeSize: 4, labelSize: 2, arrowLength: 6,
			edgeWidth: 3, labelZoom: 0.75, clusterLabelSize: 21,
			regions: { dilation: 28, blur: 8.1, edgeAlpha: 0.6, enabled: false },
		});
		assert.equal(s.sizeUnits, "world"); // the sanitizer always stamps
		assert.equal(s.nodeSize, DEFAULT_RENDER_SETTINGS.nodeSize);
		assert.equal(s.labelSize, DEFAULT_RENDER_SETTINGS.labelSize);
		assert.equal(s.arrowLength, DEFAULT_RENDER_SETTINGS.arrowLength);
		assert.equal(s.regions.dilation, DEFAULT_REGION_TUNING.dilation);
		// Unchanged semantics survive — snapped to the ladder:
		assert.equal(s.edgeWidth, 3);
		assert.equal(s.labelZoom, 0.75);
		assert.equal(s.clusterLabelSize, 20); // 21 snaps to 20
		assert.equal(s.regions.blur, 10);
		assert.equal(s.regions.edgeAlpha, 0.6);
		assert.equal(s.regions.enabled, false);
	});

	test("a stamped world-unit file keeps its size values", () => {
		const s = sanitizeRenderSettings({ sizeUnits: "world", nodeSize: 6, arrowLength: 8, labelSize: 3 });
		assert.equal(s.nodeSize, 6);
		assert.equal(s.arrowLength, 8);
		assert.equal(s.labelSize, 3);
	});

	test("the display defaults remain unchanged", () => {
		assert.equal(DEFAULT_RENDER_SETTINGS.nodeSize, 2);
		assert.equal(DEFAULT_RENDER_SETTINGS.edgeWidth, 1);
		assert.equal(DEFAULT_RENDER_SETTINGS.arrowLength, 2);
		assert.equal(DEFAULT_RENDER_SETTINGS.labelSize, 3);
		assert.equal(DEFAULT_RENDER_SETTINGS.labelZoom, 0.5);
		assert.equal(DEFAULT_REGION_TUNING.dilation, 20);
		assert.equal(DEFAULT_REGION_TUNING.blur, 40);
		assert.equal(DEFAULT_REGION_TUNING.edgeAlpha, 0.2);
	});

	test("nested sections sanitize: garbage snaps inside them without touching the rest", () => {
		const s = sanitizeRenderSettings({
			sizeUnits: "world",
			nodeSize: 3,
			regions: { blur: -5, dilation: Number.NaN, edgeAlpha: 9 },
		});
		assert.equal(s.nodeSize, 3);
		assert.equal(s.regions.blur, REGION_BLUR_LADDER[0]); // snapped to the ladder floor
		assert.equal(s.regions.edgeAlpha, 1); // snapped to the ladder top
		assert.equal(s.regions.dilation, DEFAULT_REGION_TUNING.dilation);
	});

	test("the pre-wave stored shape (no labelSize) still loads", () => {
		// localStorage-era records lacked labelSize — must not shift anything.
		const s = sanitizeRenderSettings({ sizeUnits: "world", nodeSize: 4, edgeWidth: 1, arrowLength: 5, labelZoom: 0.5, clusterLabels: true });
		assert.equal(s.labelSize, DEFAULT_RENDER_SETTINGS.labelSize);
		assert.equal(s.nodeSize, 4);
		assert.equal(s.labelZoom, 0.5);
	});
});

describe("ladder mapping (11 stops, default-centered)", () => {
	const LADDERS: [string, readonly number[], number][] = [
		["nodeSize", NODE_SIZE_LADDER, DEFAULT_RENDER_SETTINGS.nodeSize],
		["edgeWidth", EDGE_WIDTH_LADDER, DEFAULT_RENDER_SETTINGS.edgeWidth],
		["arrowLength", ARROW_LENGTH_LADDER, DEFAULT_RENDER_SETTINGS.arrowLength],
		["labelSize", LABEL_SIZE_LADDER, DEFAULT_RENDER_SETTINGS.labelSize],
		["labelZoom", LABEL_ZOOM_LADDER, DEFAULT_RENDER_SETTINGS.labelZoom],
		["clusterLabelSize", CLUSTER_LABEL_SIZE_LADDER, DEFAULT_RENDER_SETTINGS.clusterLabelSize],
		["regions.dilation", REGION_DILATION_LADDER, DEFAULT_REGION_TUNING.dilation],
		["regions.blur", REGION_BLUR_LADDER, DEFAULT_REGION_TUNING.blur],
		["regions.edgeAlpha", REGION_EDGE_ALPHA_LADDER, DEFAULT_REGION_TUNING.edgeAlpha],
	];

	test("every ladder has 11 stops; every default is stop #5 (dead-center)", () => {
		for (const [name, ladder, dflt] of LADDERS) {
			assert.equal(ladder.length, 11, name);
			assert.equal(ladder[5], dflt, name); // default at index 5 → position 50
		}
	});

	test("every value is a nice number (clean decimal, no float artifacts)", () => {
		// The worst-case granularity across all ladders is 1/40 (the
		// edge-alpha floor 0.025); everything else is eighths, quarters,
		// halves, or integers. Nothing like 2.18137...977 can ever persist.
		for (const [name, ladder] of LADDERS) {
			for (const v of ladder) {
				assert.ok(Number.isInteger(v * 40), `${name} stop ${v} isn't a clean fortieth`);
				assert.equal(String(v), `${+v.toFixed(3)}`, `${name} stop ${v} has float noise`);
			}
		}
	});

	test("round-trips: positions 0-100 step 10 hit every stop and back", () => {
		for (const [name, ladder] of LADDERS) {
			for (let i = 0; i < ladder.length; i++) {
				const p = i * 10;
				const stop = ladder[i] as number;
				assert.equal(fromLadderPosition(p, ladder), stop, `${name} @ ${p}`);
				assert.equal(toLadderPosition(stop, ladder), p, `${name} stop ${i}`);
			}
		}
	});

	test("off-ladder positions snap to the nearest stop; extremes clamp", () => {
		for (const [name, ladder] of LADDERS) {
			assert.equal(fromLadderPosition(-20, ladder), ladder[0], name);
			assert.equal(fromLadderPosition(120, ladder), ladder[ladder.length - 1], name);
			// Round-half-up at the 55 midpoint (JS Math.round), so 54 → stop 5
			// and 58 → stop 6 — the slider readout never shows a non-member.
			assert.equal(fromLadderPosition(54, ladder), ladder[5], name);
			assert.equal(fromLadderPosition(58, ladder), ladder[6], name);
		}
	});

	test("display units are absolute (ratio / 0.5)", () => {
		assert.equal(labelZoomDisplay(0.5), "1×");
		assert.equal(labelZoomDisplay(4), "8×");
		assert.equal(labelZoomDisplay(0.75), "1.5×");
		assert.equal(labelZoomDisplay(24), "48×");
		assert.equal(labelZoomDisplay(0.25), "0.5×");
		assert.equal(labelZoomDisplay(0.0625), "0.13×"); // rounded to 2 decimals
	});
});

describe("region settings", () => {
	test("blur snaps to the nearest stop and clamps out-of-range values", () => {
		assert.equal(sanitizeRegionTuning({ blur: 0 }).blur, REGION_BLUR_LADDER[0]);
		assert.equal(sanitizeRegionTuning({ blur: 99 }).blur, 100);
		assert.equal(sanitizeRegionTuning({ blur: 999 }).blur, REGION_BLUR_LADDER.at(-1));
	});

	test("only an explicit false turns off the region tints", () => {
		assert.equal(sanitizeRegionTuning({}).enabled, true);
		assert.equal(sanitizeRegionTuning({ enabled: true }).enabled, true);
		assert.equal(sanitizeRenderSettings({ regions: { enabled: "no" } }).regions.enabled, true);
		assert.equal(sanitizeRegionTuning({ enabled: false, blur: Number.NaN }).enabled, false);
	});
});
