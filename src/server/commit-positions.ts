/** Save the coordinates of the visible map, including argument junctions.
 * If a merge landed during the drag, extend those coordinates with new nodes. */
import type { Position } from "../core/contracts.ts";
import { deriveView, reviewedGraph } from "../core/graph.ts";
import { settleGraphLayout } from "../core/layout-settle.ts";
import { stores } from "./stores.ts";

/** Run once before pending imports resume. GET /api/graph remains read-only. */
export async function initializeGraphLayout() {
	if (stores.graphStore.needsLayout()) await settleGraphLayout(stores.graphStore, stores.chatStore, true);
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
	const known = new Set(deriveView(reviewedGraph(stores.graphStore)).nodes.map((n) => n.id));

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

	const current = stores.graphStore.readPositions();
	const next = { ...positions };
	for (const id of known) if (!next[id] && current[id]) next[id] = current[id];
	stores.graphStore.writePositions(next);
	if (Object.keys(next).length < known.size) await settleGraphLayout(stores.graphStore, stores.chatStore);
	return positions;
}
