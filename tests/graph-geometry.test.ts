import assert from "node:assert/strict";
import { it, describe } from "node:test";
import { GraphCanvasRenderer } from "../components/graph-canvas.ts";
import { DEFAULT_PHYSICS_TUNING } from "../src/core/render-settings.ts";
import { MIN_CLUSTER_SIZE } from "../src/core/clusters.ts";
import { clusterHue } from "../components/cluster-geometry.ts";
import { FIT_ZOOM_MAX, ZOOM_MAX, fitGraphView, fitZoomFor, zoomedGraphView } from "../components/pan-zoom.ts";

/** Physics tuning on the live renderer: applying the saved tuning on load
 *  must not re-anneal (and re-save) the layout; a real change still does. */

// The class is DOM-bound; drive the one method on a stub instance.
function stub() {
	const calls = { builds: 0, alphas: [] as number[] };
	const r = Object.create(GraphCanvasRenderer.prototype) as Record<string, unknown>;
	Object.assign(r, {
		physicsTuning: DEFAULT_PHYSICS_TUNING,
		simActive: false,
		markDirty() {},
		buildSim(this: Record<string, unknown>) {
			calls.builds++;
			this.sim = { alpha(v: number) { calls.alphas.push(v); return this; } };
		},
	});
	return { r: r as unknown as { setPhysicsTuning: GraphCanvasRenderer["setPhysicsTuning"]; simActive: boolean }, calls };
}
const saved = { ...DEFAULT_PHYSICS_TUNING, depthMode: "vertical" as const, chargeStrength: -240 };

it("re-applying the tuning the renderer already has does nothing", () => {
	const { r, calls } = stub();
	r.setPhysicsTuning({ ...DEFAULT_PHYSICS_TUNING });
	assert.equal(calls.builds, 0);
	assert.equal(r.simActive, false);
});

it("the saved tuning applied on load rebuilds the sim without re-annealing", () => {
	const { r, calls } = stub();
	r.setPhysicsTuning(saved, false);
	assert.equal(calls.builds, 1);
	assert.deepEqual(calls.alphas, []);
	assert.equal(r.simActive, false);
});

it("a real tuning change re-anneals", () => {
	const { r, calls } = stub();
	r.setPhysicsTuning(saved);
	assert.deepEqual(calls.alphas, [1]);
	assert.equal(r.simActive, true);
});

it("shows clusters from three nodes and assigns stable, varied hues", () => {
	assert.equal(MIN_CLUSTER_SIZE, 3);
	const hues = Array.from({ length: 40 }, (_, i) => clusterHue(`cluster-${i}`));
	assert.ok(new Set(hues).size > 20);
	hues.forEach((hue, i) => {
		assert.equal(clusterHue(`cluster-${i}`), hue);
		assert.ok(hue >= 0 && hue < 360);
	});
});

/**
 * Pure tests for the shared pan/zoom viewport math (components/pan-zoom.ts),
 * harvested from the plan popup so the mermaid focus overlay runs the same
 * fit-floor geometry: fully zoomed out IS the fit, panning locks at the
 * floor (and re-centers), wheel zooms to the cursor, ceiling 4×. Pure
 * function coverage — no DOM, no rendering (the overlays' live pointer
 * wiring is exercised in the browser; these tests pin the math it runs).
 */

describe("fitZoomFor", () => {
	it("binds on the axis that runs out of room (wide box → width)", () => {
		assert.equal(fitZoomFor({ w: 800, h: 400 }, { w: 400, h: 300 }), 384 / 800);
	});

	it("binds on height for a tall box", () => {
		assert.equal(fitZoomFor({ w: 400, h: 800 }, { w: 400, h: 300 }), 284 / 800);
	});

	it("caps the fit at FIT_ZOOM_MAX — a tiny box must not blow up", () => {
		assert.equal(fitZoomFor({ w: 50, h: 50 }, { w: 1000, h: 1000 }), FIT_ZOOM_MAX);
	});

	it("degenerate viewport (zero-sized) renders at 1×", () => {
		assert.equal(fitZoomFor({ w: 400, h: 300 }, { w: 0, h: 0 }), 1);
	});
});

describe("fitGraphView", () => {
	it("centers the box at the given zoom", () => {
		assert.deepEqual(fitGraphView({ w: 800, h: 400 }, { w: 400, h: 300 }, 0.5), {
			x: (400 - 400) / 2,
			y: (300 - 200) / 2,
			zoom: 0.5,
		});
	});
});

describe("zoomedGraphView", () => {
	const box = { w: 800, h: 400 };
	const viewport = { w: 400, h: 300 };
	const floor = fitZoomFor(box, viewport);

	it("zooms to the focus point: the focus stays visually fixed", () => {
		const out = zoomedGraphView({ x: 0, y: 0, zoom: 1 }, 1.25, floor, { x: 200, y: 150 }, box, viewport);
		assert.equal(out.zoom, 1.25);
		// focus.x - x_out = (focus.x - x_in) * k → the cursor anchors.
		assert.equal(200 - out.x, 200 * 1.25);
		assert.equal(150 - out.y, 150 * 1.25);
	});

	it("clamps at the floor and re-fits + RE-CENTERS (the fit is the floor)", () => {
		const nearFloor = { x: -100, y: 40, zoom: floor * 1.1 };
		const out = zoomedGraphView(nearFloor, 0.5, floor, { x: 200, y: 150 }, box, viewport);
		assert.deepEqual(out, fitGraphView(box, viewport, floor));
	});

	it("clamps at ZOOM_MAX", () => {
		const atMax = { x: 0, y: 0, zoom: ZOOM_MAX };
		const out = zoomedGraphView(atMax, 2, floor, { x: 200, y: 150 }, box, viewport);
		assert.deepEqual(out, atMax);
	});

	it("no-ops when the factor lands exactly on the current zoom", () => {
		const view = { x: -37, y: 12, zoom: 1 };
		const out = zoomedGraphView(view, 1, floor, { x: 0, y: 0 }, box, viewport);
		assert.equal(out, view);
	});
});
