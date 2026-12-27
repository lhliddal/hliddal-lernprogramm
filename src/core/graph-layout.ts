import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from "d3-force";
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
	map.combos.sort((a, b) => compare(a.id, b.id));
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

type Point = Position & { vx: number; vy: number; share: number };

/** Only statements move. Each group pulls towards its members' current mean,
 * so it can travel and change shape as the knowledge network settles. */
function arrange(map: GraphMap) {
	const bodies = new Map<string, Point>();
	const details = new Map<string, string[]>();
	for (const { id, data } of map.nodes) {
		if (!data.detail) continue;
		const parent = map.bases.get(id)!;
		if (!details.has(parent)) details.set(parent, []);
		details.get(parent)!.push(id);
	}
	for (const { id, paths, data } of map.nodes) {
		if (data.detail || data.inline) continue;
		const index = bodies.size;
		const angle = index * 2.39996323, r = 20 * Math.sqrt(index);
		bodies.set(id, { x: r * Math.cos(angle), y: r * Math.sin(angle), vx: 0, vy: 0, share: 1 / Math.max(1, paths.length) });
	}
	// Small subjects have fewer internal links holding them together. Give
	// them a stronger pull, tapering off with their approximate linear size.
	const groups = map.combos.filter(c => c.data.members.length > 1).map(({ data }) => {
		const members = data.members.flatMap(id => bodies.get(id) ?? []);
		const strength = data.kind === "subject"
			? 0.055 + 0.8 / Math.sqrt(members.length + 9)
			: data.kind === "parent" ? 0.11 : 0.17;
		const mass = members.reduce((sum, p) => sum + p.share, 0);
		return { members, strength, mass };
	});
	function cohesion(alpha: number) {
		for (const { members, strength, mass } of groups) {
			if (!mass) continue;
			let x = 0, y = 0;
			for (const p of members) { x += p.x * p.share; y += p.y * p.share; }
			x /= mass;
			y /= mass;
			for (const p of members) {
				p.vx += (x - p.x) * strength * alpha * p.share;
				p.vy += (y - p.y) * strength * alpha * p.share;
			}
		}
	}

	// Shared foundations and longer paths transmit attraction through their
	// real links. No extra edges or artificial region centres are needed.
	const links = orderedLinks(bodies.keys(), map.edges.filter(e => bodies.has(e.from) && bodies.has(e.to))).map(({ from, to }) => ({
		source: bodies.get(from)!, target: bodies.get(to)!,
	}));
	const radii = new Map([...details].map(([parent, children]) => [bodies.get(parent)!, Math.max(34, 5 * children.length)]));
	forceSimulation<Point, typeof links[number]>([...bodies.values()]).stop()
		.force("x", forceX<Point>().strength(0.003))
		.force("y", forceY<Point>().strength(0.003))
		.force("cohesion", cohesion)
		.force("links", forceLink<Point, typeof links[number]>(links).distance(34).strength(0.24))
		.force("repel", forceManyBody<Point>().strength(-50).distanceMax(500))
		.force("space", forceCollide<Point>(p => radii.get(p) ?? 13))
		.alphaDecay(0.035).tick(160);
	const positions = new Map([...bodies].map(([id, { x, y }]) => [id, { x, y }] as const));
	// Keep details within reach of their method, even for shared concepts
	// whose other subjects would pull them to the far side of the map.
	for (const [parent, children] of details) {
		const p = bodies.get(parent)!;
		const radius = radii.get(p)!;
		children.forEach((id, i) => {
			const angle = 2 * Math.PI * i / children.length - Math.PI / 2;
			positions.set(id, { x: p.x + radius * Math.cos(angle), y: p.y + radius * Math.sin(angle) });
		});
	}
	for (const { id, data } of map.nodes) {
		if (data.inline) positions.set(id, { ...positions.get(map.bases.get(id)!)! });
	}
	return positions;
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
		map.nodes.map(n => [n.id, n.paths.map(path => path.map(p => p.id)),
			...(n.data.detail || n.data.inline ? [n.data.detail ? "detail" : "inline", map.bases.get(n.id)] : [])]),
		orderedLinks(map.nodes.map(n => n.id), map.edges),
		graph.impLinks.toSorted((a, b) => compare(a.id, b.id)).map(l => [l.id, l.premises.toSorted(), l.conclusion]),
	];
}
