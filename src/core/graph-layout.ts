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
	// Only the solver discounts prerequisites. Roads still show actual counts.
	return links.map(({ from, to, count, related = 0 }) => {
		if (rank(from) > rank(to)) [from, to] = [to, from];
		return { from, to, count: related + 0.5 * (count - related) };
	})
		.sort((a, b) => rank(a.from) - rank(b.from) || rank(a.to) - rank(b.to));
}

function physicalLinks(map: GraphMap) {
	const ids = new Set(map.nodes.filter(n => n.data.detail).map(n => n.id));
	if (!ids.size) return [];
	const owners = new Map(map.nodes.map(n => [n.id, n.data.inline ? map.bases.get(n.id)! : n.id]));
	return orderedLinks(owners.keys(), map.project(owners).filter(e => ids.has(e.from) || ids.has(e.to)));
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

type Point = Position & { vx: number; vy: number; degree: number; share: number };

// Two-axis spectral warm start by sparse orthogonal iteration. A region
// contributes its mean instead of adding every pair of members as a link.
function spectralStart(points: Point[], links: { source: Point; target: Point; strength: number }[],
	groups: { members: Point[]; strength: number }[]) {
	// Fixed seed keeps the embedding reproducible across reloads.
	let seed = 1;
	const noise = () => (seed = seed * 16807 % 2147483647) / 2147483647 - 0.5;
	for (const p of points) { p.x = noise(); p.y = noise(); }
	for (const { source, target, strength } of links) {
		source.degree += strength;
		target.degree += strength;
	}
	for (const { members, strength } of groups) for (const p of members) p.degree += strength;
	const mass = points.reduce((sum, p) => sum + p.degree, 0);
	if (!mass) return;
	for (let step = 0; step < 48; step++) {
		for (const p of points) { p.vx = p.vy = 0; }
		for (const { source: a, target: b, strength } of links) {
			a.vx += strength * b.x; a.vy += strength * b.y;
			b.vx += strength * a.x; b.vy += strength * a.y;
		}
		for (const { members, strength } of groups) {
			let x = 0, y = 0;
			for (const p of members) { x += p.x; y += p.y; }
			for (const p of members) {
				p.vx += strength * x / members.length;
				p.vy += strength * y / members.length;
			}
		}
		// Remove translation and keep the two directions independent.
		let mx = 0, my = 0;
		for (const p of points) {
			p.x = (p.x + p.vx / p.degree) / 2;
			p.y = (p.y + p.vy / p.degree) / 2;
			mx += p.x * p.degree; my += p.y * p.degree;
		}
		let xx = 0, xy = 0, yy = 0;
		for (const p of points) {
			p.x -= mx / mass; p.y -= my / mass;
			xx += p.degree * p.x * p.x;
			xy += p.degree * p.x * p.y;
		}
		for (const p of points) {
			p.y -= p.x * xy / Math.max(xx, 1e-12);
			yy += p.degree * p.y * p.y;
		}
		const sx = Math.sqrt(mass / Math.max(xx, 1e-12)), sy = Math.sqrt(mass / Math.max(yy, 1e-12));
		for (const p of points) { p.x *= sx; p.y *= sy; }
	}
	// Bound outliers from small components and separate identical neighbours.
	const scale = 16 * Math.sqrt(points.length);
	for (const p of points) {
		p.x = scale * Math.tanh(p.x) + 20 * noise();
		p.y = scale * Math.tanh(p.y) + 20 * noise();
		p.vx = p.vy = 0;
	}
}

/** Only statements move. Each group pulls towards its members' current mean,
 * so it can travel and change shape as the knowledge network settles. */
function arrange(map: GraphMap) {
	const bodies = new Map<string, Point>();
	const parents = new Map(map.nodes.filter(n => n.data.detail).map(n => [n.id, map.bases.get(n.id)!]));
	for (const { id, paths, data } of map.nodes) {
		if (data.inline) continue;
		// A small background weight keeps isolated nodes finite.
		bodies.set(id, { x: 0, y: 0, vx: 0, vy: 0, degree: 0.1, share: (data.detail ? 0.06 : 1) / Math.max(1, paths.length) });
	}
	// Small subjects have fewer internal links holding them together. Give
	// them a stronger pull, tapering off with their approximate linear size.
	const groups = map.combos.filter(c => c.data.members.length > 1).map(({ data }) => {
		const members = data.members.flatMap(id => bodies.get(id) ?? []);
		const strength = data.kind === "subject"
			? 0.04 + 0.8 / Math.sqrt(members.length + 4)
			: data.kind === "parent" ? 0.12 : 0.2;
		const mass = members.reduce((sum, p) => sum + p.share, 0);
		return { members, strength, mass };
	});
	// Regions hold their members together. Only knowledge links pull across regions.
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

	const paths = new Map(map.nodes.map(n => [n.id, n.paths]));
	const links = orderedLinks(bodies.keys(), map.edges)
		.filter(({ from, to }) => !parents.has(from) && !parents.has(to))
		.map(({ from, to, count }) => {
			const left = paths.get(from)!, right = paths.get(to)!;
			const sameSubject = !left.length || !right.length || left.some(a => right.some(b => a.at(-1) === b.at(-1)));
			return {
				source: bodies.get(from)!, target: bodies.get(to)!,
				distance: sameSubject ? 34 : 50, strength: 0.55 * Math.sqrt(Math.min(count, 3)),
			};
		});
	const neighbours = new Map<string, Set<string>>();
	for (const { from, to } of physicalLinks(map)) {
		for (const [id, other] of [[from, to], [to, from]] as const) {
			if (!parents.has(id) || parents.get(id) === other) continue;
			if (!neighbours.has(id)) neighbours.set(id, new Set());
			neighbours.get(id)!.add(other);
		}
	}
	const local = [...parents].map(([id, parent]) => ({
		source: bodies.get(parent)!, target: bodies.get(id)!, strength: 0.8, distance: 34,
	}));
	const siblings = new Map<string, string[]>();
	for (const [id, parent] of parents) {
		const adjacent = neighbours.get(id);
		for (const other of siblings.get(parent) ?? []) {
			const shared = adjacent ? [...adjacent].filter(n => neighbours.get(other)?.has(n)).length : 0;
			const evidence = shared + (adjacent?.has(other) ? 2 : 0);
			if (evidence) {
				local.push({ source: bodies.get(id)!, target: bodies.get(other)!, strength: 0.75 * evidence / (1 + evidence), distance: 26 });
			}
		}
		if (!siblings.has(parent)) siblings.set(parent, []);
		siblings.get(parent)!.push(id);
	}
	// A distant subject may orient a detail but must not pull it away.
	function orient(alpha: number) {
		for (const [id, adjacent] of neighbours) {
			const p = bodies.get(id)!;
			for (const other of adjacent) {
				if (parents.get(id) === parents.get(other)) continue;
				const q = bodies.get(other)!;
				const dx = q.x - p.x, dy = q.y - p.y;
				const pull = 3 * alpha / (Math.max(1, Math.hypot(dx, dy)) * adjacent.size);
				p.vx += dx * pull;
				p.vy += dy * pull;
			}
		}
	}
	const points = [...bodies.values()];
	spectralStart(points, [...links, ...local], groups);
	const simulation = forceSimulation<Point, typeof links[number]>(points).stop();
	const nearby = forceLink<Point, typeof local[number]>(local).distance(l => l.distance).strength(l => l.strength);
	nearby.initialize(simulation.nodes(), simulation.randomSource());
	simulation
		.force("x", forceX<Point>().strength(0.003))
		.force("y", forceY<Point>().strength(0.003))
		.force("cohesion", cohesion)
		.force("orient", orient)
		.force("links", forceLink<Point, typeof links[number]>(links).distance(l => l.distance).strength(l => l.strength))
		.force("repel", forceManyBody<Point>().strength(-50).distanceMax(500))
		.force("nearby", alpha => nearby(Math.max(0.35, alpha)))
		.force("space", forceCollide<Point>(13).iterations(parents.size ? 3 : 1))
		.alphaDecay(0.035).tick(160);
	const positions = new Map([...bodies].map(([id, { x, y }]) => [id, { x, y }] as const));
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
		...(map.nodes.some(n => n.data.detail) ? [physicalLinks(map)] : []),
		graph.impLinks.toSorted((a, b) => compare(a.id, b.id)).map(l => [l.id, l.premises.toSorted(), l.conclusion]),
	];
}
