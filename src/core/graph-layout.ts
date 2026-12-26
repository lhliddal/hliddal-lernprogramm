import { forceCollide, forceLink, forceSimulation, forceX, forceY } from "d3-force";
import type { GraphSnapshot, Position } from "./contracts/graph.ts";
import { graphMap, type GraphMap } from "./graph-map.ts";

export type LayoutInput = Pick<GraphSnapshot, "nodes" | "edges" | "clusters" | "impLinks">;
type Coordinates = ReadonlyMap<string, Position>;

function valid(p?: Position): p is Position {
	return !!p && Number.isFinite(p.x) && Number.isFinite(p.y);
}

// The simulation is order-sensitive. Import order and randomly assigned
// identifiers must not decide the starting spiral or the order of springs.
function compare(a: string, b: string) {
	return a < b ? -1 : a > b ? 1 : 0;
}

function layoutMap(graph: LayoutInput) {
	const nodes = graph.nodes.toSorted((a, b) => compare(a.statement, b.statement) || compare(a.id, b.id));
	const map = graphMap({ ...graph, nodes });
	const rank = new Map(nodes.map((n, i) => [n.id, i]));
	for (const { data } of map.combos) data.members.sort((a, b) => rank.get(a)! - rank.get(b)!);
	return map;
}

function orderedLinks(nodes: Iterable<string>, links: GraphMap["edges"]) {
	const order = new Map(Array.from(nodes, (id, i) => [id, i]));
	const rank = (id: string) => order.get(id)!;
	return links.map(({ from, to, count }) => rank(from) < rank(to) ? { from, to, count } : { from: to, to: from, count })
		.sort((a, b) => rank(a.from) - rank(b.from) || rank(a.to) - rank(b.to));
}

/** Only an intact snapshot can be reused. A solve always starts from the
 * same inputs, including after growth, regrouping or an explicit reset. */
export async function graphLayout(graph: LayoutInput, cached?: Coordinates): Promise<Map<string, Position>> {
	if (cached?.size === graph.nodes.length && graph.nodes.every(n => valid(cached.get(n.id)))) return new Map(cached);
	const positions = arrange(layoutMap(graph));
	for (const { id, premises, conclusion } of graph.impLinks) {
		const start = graphCenter(premises.toSorted(), positions), end = positions.get(conclusion);
		if (start && end) positions.set(id, { x: (start.x + 2 * end.x) / 3, y: (start.y + 2 * end.y) / 3 });
	}
	return positions;
}

type Region = Position & { parent?: string; root?: string; origin: Position; r: number };
type Point = Position & { home: Position };
const points = 0.94;

/** Project the same dependencies at each depth. Children inherit the
 * displacement of their parent and shorter branches keep their last topic. */
function arrange(map: GraphMap) {
	const subjects = 0.45, topics = 0.82;
	const initial = new Map<string, Position>();
	for (const [index, { id }] of map.nodes.entries()) {
		const angle = index * 2.39996323, r = 20 * Math.sqrt(index);
		initial.set(id, { x: r * Math.cos(angle), y: r * Math.sin(angle) });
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
		const ties = orderedLinks(active.keys(), map.project(membership)).map(({ from, to, count }) => ({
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
	return relaxPoints(bodies, orderedLinks(bodies.keys(), map.edges));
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

/** Capture the geometry, ignoring labels and relation changes that leave
 * the projected springs unchanged. */
export function layoutGeometry(graph: LayoutInput) {
	const map = layoutMap(graph);
	return [
		map.nodes.map(n => [n.id, n.parents.map(p => p.id)]),
		orderedLinks(map.nodes.map(n => n.id), map.edges),
		graph.impLinks.toSorted((a, b) => compare(a.id, b.id)).map(l => [l.id, l.premises.toSorted(), l.conclusion]),
	];
}
