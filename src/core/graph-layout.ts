import { forceCollide, forceLink, forceSimulation, forceX, forceY } from "d3-force";
import type { GraphSnapshot, Position } from "./contracts/graph.ts";
import { graphMap, type GraphMap } from "./graph-map.ts";

export type LayoutInput = Pick<GraphSnapshot, "nodes" | "edges" | "clusters" | "impLinks">;
type Coordinates = ReadonlyMap<string, Position>;

function valid(p?: Position): p is Position {
	return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
}

/** Saved Canvas coordinates are anchors. A previous layout from another
 * renderer, or before regrouping, provides orientation but no constraints. */
export async function graphLayout(
	graph: LayoutInput, previous?: Coordinates, seed?: Coordinates,
): Promise<Map<string, Position>> {
	const positions = new Map<string, Position>();
	for (const { id } of graph.nodes) {
		const p = previous?.get(id);
		if (valid(p)) positions.set(id, { x: p.x, y: p.y });
	}
	if (positions.size === graph.nodes.length) return positions;

	const map = graphMap(graph);
	// Junctions must not reserve space, even in a partially saved map.
	for (const { id } of graph.impLinks) positions.delete(id);
	if (positions.size) {
		// Give new subjects their own layout beside the saved map.
		const fresh = new Set(map.combos.filter(c => c.data.kind === "subject" && !c.data.members.some(id => positions.has(id)))
			.flatMap(c => c.data.members));
		if (fresh.size) {
			for (const { id, conclusion } of graph.impLinks) if (fresh.has(conclusion)) fresh.add(id);
			const island = arrange(graphMap(graph, fresh));
			const a = graphBounds(positions.values()), b = graphBounds(island.values());
			const beside = a.width < 1.5 * a.height;
			const dx = a.x - b.x + (beside ? (a.width + b.width) / 2 + 160 : 0);
			const dy = a.y - b.y + (beside ? 0 : (a.height + b.height) / 2 + 160);
			for (const [id, p] of island) positions.set(id, { x: p.x + dx, y: p.y + dy });
		}
		if (map.nodes.some(n => !positions.has(n.id))) extend(map, positions);
	} else {
		for (const [id, p] of arrange(map, seed)) positions.set(id, p);
	}

	return withJunctions(graph, positions, previous);
}

function withJunctions(graph: LayoutInput, positions: Map<string, Position>, previous?: Coordinates) {
	// Keep the ledger compatible with the complete argument view. Technical
	// junctions never enter the simulations or stand in for a statement.
	for (const { id, premises, conclusion } of graph.impLinks) {
		const saved = previous?.get(id);
		if (valid(saved)) { positions.set(id, saved); continue; }
		const start = graphCenter(premises, positions), end = positions.get(conclusion);
		if (start && end) positions.set(id, { x: (start.x + 2 * end.x) / 3, y: (start.y + 2 * end.y) / 3 });
	}
	return positions;
}

type Region = Position & { parent?: string; root?: string; origin: Position; r: number };
type Point = Position & { home: Position };
const points = 0.94;

/** Project the same dependencies at each depth. Children inherit the
 * displacement of their parent and shorter branches keep their last topic. */
function arrange(map: GraphMap, seed?: Coordinates) {
	const subjects = 0.45, topics = 0.82;
	const initial = new Map<string, Position>();
	for (const [index, { id }] of map.nodes.entries()) {
		const p = seed?.get(id);
		initial.set(id, valid(p) ? p : spiral(index));
	}
	const regions = new Map<string, Region>();
	let depth = 0;
	for (const { id, combo, data } of map.combos) {
		const origin = graphCenter(data.members, initial)!;
		depth = Math.max(depth, data.depth);
		const inset = data.kind === "leaf" ? 0 : data.depth ? 3 : 12;
		const r = (15 * points + inset * topics) * Math.sqrt(data.members.length) + 12 * topics;
		regions.set(id, { ...origin, parent: combo, origin, r });
	}
	for (let d = 0; d <= depth; d++) {
		const membership = new Map<string, string>();
		const active = new Map<string, Region>();
		for (const n of map.nodes) {
			const leaf = n.parents[0];
			const c = n.parents.at(-d - 1) ?? (leaf?.data.kind === "leaf" ? leaf : null);
			if (!c) continue;
			membership.set(n.id, c.id);
			if (active.has(c.id)) continue;
			const region = regions.get(c.id)!;
			active.set(c.id, region);
			region.root = n.parents.at(-1)?.id;
			if (c.data.depth !== d) continue;
			const parent = c.combo ? regions.get(c.combo) : undefined;
			for (const axis of ["x", "y"] as const) {
				const start = region.origin[axis];
				region[axis] = parent ? parent[axis] + (start - parent.origin[axis]) * topics * 0.7 : start * subjects;
			}
		}
		if (!active.size) continue;
		const ties = map.project(membership).map(({ from, to, count }) => ({
			source: active.get(from)!, target: active.get(to)!, count,
		}));
		type Tie = typeof ties[number];
		forceSimulation<Region, Tie>([...active.values()]).stop()
			.force("x", forceX<Region>(i => i.x).strength(0.09))
			.force("y", forceY<Region>(i => i.y).strength(0.09))
			.force("links", forceLink<Region, Tie>(ties)
				.distance(e => e.source.r + e.target.r + (d ? 14 * topics : 245 * subjects))
				.strength(({ source, target, count }) => {
					const pull = source.parent === target.parent ? 0.13 : source.root === target.root ? 0.06 : 0.004;
					return Math.min(0.4, Math.sqrt(count) * pull);
				}))
			.force("space", forceCollide<Region>(i => i.r).iterations(2))
			.alphaDecay(0.055).tick(95);
	}

	const bodies = new Map<string, Point>();
	for (const { id, combo } of map.nodes) {
		const p = initial.get(id)!;
		const region = combo ? regions.get(combo) : undefined;
		const home = region ?? p;
		const origin = region?.origin ?? p;
		bodies.set(id, { home, x: home.x + (p.x - origin.x) * points, y: home.y + (p.y - origin.y) * points });
	}
	return relaxPoints(bodies, map.edges);
}

function relaxPoints(bodies: Map<string, Point>, edges: GraphMap["edges"]) {
	const links = edges.map(({ from, to }) => ({ source: bodies.get(from)!, target: bodies.get(to)! }));
	type Link = typeof links[number];
	forceSimulation<Point, Link>([...bodies.values()]).stop()
		.force("x", forceX<Point>(p => p.home.x).strength(0.24))
		.force("y", forceY<Point>(p => p.home.y).strength(0.24))
		.force("links", forceLink<Point, Link>(links).distance(36 * points)
			.strength(e => e.source.home === e.target.home ? 0.48 : 0.02))
		.force("space", forceCollide<Point>(13 * points))
		.alphaDecay(0.085).tick(58);
	return new Map([...bodies].map(([id, { x, y }]) => [id, { x, y }]));
}

export function graphBounds(points: Iterable<Position>) {
	let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
	for (const { x, y } of points) {
		left = Math.min(left, x);
		right = Math.max(right, x);
		top = Math.min(top, y);
		bottom = Math.max(bottom, y);
	}
	if (left === Infinity) return { x: 0, y: 0, width: 0, height: 0 };
	return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
}

export function graphCenter(ids: readonly string[], positions: Coordinates) {
	let x = 0, y = 0, count = 0;
	for (const id of ids) {
		const p = positions.get(id);
		if (!p) continue;
		x += p.x;
		y += p.y;
		count++;
	}
	return count ? { x: x / count, y: y / count } : undefined;
}

/** Grow connected batches from their saved neighbours, then place isolated
 * members near their topic or its nearest known parent. No new simulation. */
function extend(map: GraphMap, positions: Map<string, Position>) {
	const byId = new Map(map.nodes.map(n => [n.id, n]));
	const homes = new Map<string, Position>();
	for (const { id, data } of map.combos) {
		const p = graphCenter(data.members, positions);
		if (p) homes.set(id, p);
	}
	const neighbours = new Map(map.nodes.map(n => [n.id, [] as string[]]));
	for (const { from, to } of map.edges) {
		if (byId.get(from)?.combo !== byId.get(to)?.combo) continue;
		neighbours.get(from)!.push(to);
		neighbours.get(to)!.push(from);
	}
	const remaining = new Set(map.nodes.map(n => n.id).filter(id => !positions.has(id)).sort());
	const next = new Set<string>();
	const enqueue = (id: string) => {
		for (const neighbour of neighbours.get(id) ?? []) if (remaining.has(neighbour)) next.add(neighbour);
	};
	for (const id of [...positions.keys()].sort()) enqueue(id);
	const box = graphBounds(positions.values());
	let rim = { x: box.x + box.width / 2 + 120, y: box.y };
	// A batch of isolates often shares a single origin. Occupied spots
	// stay occupied for this solve, so resume the spiral where it left off.
	const cursor = new Map<Position, number>();
	while (remaining.size) {
		const id = next.values().next().value ?? remaining.values().next().value!;
		remaining.delete(id);
		next.delete(id);
		const node = byId.get(id)!;
		const home = node.parents.find(c => homes.has(c.id));
		const near = graphCenter(neighbours.get(id)!, positions);
		const origin = near ?? (home ? homes.get(home.id) : undefined);
		const anchor = origin ?? rim;
		for (let i = cursor.get(anchor) ?? 0; ; i++) {
			// A growing chain should not repeat the same displacement at every hop.
			const delta = spiral(i, near ? positions.size : 0);
			const x = anchor.x + delta.x, y = anchor.y + delta.y;
			let free = true;
			for (const [other, p] of positions) {
				if (Math.abs(x - p.x) >= 64 || Math.abs(y - p.y) >= 64) continue;
				const gap = byId.get(other)?.combo === node.combo ? 26 : 64;
				if ((x - p.x) ** 2 + (y - p.y) ** 2 < gap ** 2) { free = false; break; }
			}
			if (!free) continue;
			const p = { x, y };
			positions.set(id, p);
			cursor.set(anchor, i + 1);
			for (const group of node.parents) if (!homes.has(group.id)) homes.set(group.id, p);
			break;
		}
		if (!origin && node.combo) rim = { x: rim.x + 180, y: box.y };
		enqueue(id);
	}
}

function spiral(i: number, phase = 0) {
	const r = 20 * Math.sqrt(i);
	const angle = (i + phase) * 2.39996323;
	return { x: r * Math.cos(angle), y: r * Math.sin(angle) };
}

/** Compare the inputs the force solver actually sees, after projecting complete
 * arguments. A different relation label need not move a single point. */
export function reviewedLayout(before: LayoutInput, after: LayoutInput, saved: Coordinates) {
	const old = graphMap(before), next = graphMap(after);
	const previous = new Map(old.nodes.map(n => [n.id, n.combo]));
	const regroup = () => graphLayout(after, undefined, saved);
	if (previous.size !== next.nodes.length || next.nodes.some(n => !previous.has(n.id) || previous.get(n.id) !== n.combo)) return regroup();

	const pairs = (map: GraphMap) => new Map(map.edges.map(e => [JSON.stringify([e.from, e.to]), e]));
	const a = pairs(old), b = pairs(next);
	const local = new Set<string>();
	for (const key of new Set([...a.keys(), ...b.keys()])) {
		if (a.get(key)?.count === b.get(key)?.count) continue;
		const { from, to } = (a.get(key) ?? b.get(key))!;
		const region = previous.get(from);
		// Inter-region ties affect the parent simulation. Within a region
		// the point solver uses one spring per pair, independent of count.
		if (!region || region !== previous.get(to)) return regroup();
		if (!a.has(key) || !b.has(key)) local.add(region);
	}
	if (!local.size) {
		// Metadata alone must not trigger placement of unrelated missing points.
		const junctions = new Set(before.impLinks.map(link => link.id));
		if (after.impLinks.length === junctions.size && after.impLinks.every(link => junctions.has(link.id))) return saved;
		return graphLayout(after, saved);
	}
	if (next.nodes.some(n => !valid(saved.get(n.id)))) return regroup();

	const positions = new Map(next.nodes.map(n => [n.id, saved.get(n.id)!]));
	const bodies = new Map<string, Point>();
	for (const { id, data } of next.combos) {
		if (!local.has(id)) continue;
		const home = graphCenter(data.members, positions)!;
		for (const member of data.members) {
			if (previous.get(member) === id) bodies.set(member, { ...positions.get(member)!, home });
		}
	}
	const links = next.edges.filter(e => bodies.has(e.from) && bodies.has(e.to));
	for (const [id, point] of relaxPoints(bodies, links)) positions.set(id, point);
	return withJunctions(after, positions);
}
