/** Save the coordinates of the visible map, including argument junctions.
 * Apply explicit drags on top of a complete layout for the current graph. */
import type { Position } from "../core/contracts.ts";
import { layoutKey } from "../core/graph.ts";
import { graphLayout } from "../core/graph-layout.ts";
import { layoutInputs, settleGraphLayout } from "../core/layout-settle.ts";
import { stores } from "./stores.ts";

/** Run once before pending imports resume. GET /api/graph remains read-only. */
export async function initializeGraphLayout() {
	await settleGraphLayout(stores.graphStore, stores.chatStore);
}

/** Max |x| or |y| accepted — NaN/Infinity clamp here, absurd too. */
const MAX_COORD = 1e6;

/**
 * Accepts the raw PUT body (a Record of id → {x, y}) and returns the
 * sanitized positions actually persisted (empty object = nothing written,
 * e.g. a body with no known ids — the caller reports but never fails).
 */
export async function commitPositions(input: unknown): Promise<Record<string, Position>> {
	if (typeof input !== "object" || input === null) return {};
	const raw = input as Record<string, unknown>;

	// Only ids the canvas's world actually has: stored propositions plus
	// the DERIVED arg_ implication nodes (deriveView of the current graph
	// — the same derivation the snapshot serves, so ids agree by
	// construction).
	const { input: graph } = layoutInputs(stores.graphStore, stores.chatStore);
	const known = new Set(graph.nodes.map(n => n.id));

	const positions: Record<string, Position> = {};
	for (const [id, value] of Object.entries(raw)) {
		if (!known.has(id)) continue;
		if (typeof value !== "object" || value === null) continue;
		const { x, y } = value as Record<string, unknown>;
		if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y))
			continue;
		positions[id] = {
			x: Math.min(Math.max(x, -MAX_COORD), MAX_COORD),
			y: Math.min(Math.max(y, -MAX_COORD), MAX_COORD),
		};
	}
	if (Object.keys(positions).length === 0) return {};

	const key = layoutKey(graph);
	const current = stores.graphStore.readPositions(key);
	const next = { ...current, ...positions };
	if (Object.keys(next).length < known.size) {
		const layout = await graphLayout(graph);
		for (const [id, point] of layout) next[id] ??= point;
	}
	stores.graphStore.writePositions(next, key);
	return positions;
}
