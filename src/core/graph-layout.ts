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
	const groups = map.combos.filter(c => c.data.members.length > 1).map(({ id, data }) => {
		const members = data.members.flatMap(id => bodies.get(id) ?? []);
		const strength = data.kind === "subject"
			? 0.055 + 0.8 / Math.sqrt(members.length + 9)
			: data.kind === "parent" ? 0.15 : 0.24;
		const mass = members.reduce((sum, p) => sum + p.share, 0);
		return { id, members, strength, mass, x: 0, y: 0, dx: 0, dy: 0 };
	});
	// Each connection also pulls the distinct regions on its two paths.
	// Split its weight across multiple memberships so shared concepts count once.
	type Group = typeof groups[number];
	const pulls = new Map<Group, Map<Group, number>>();
	const regions = new Map(groups.map(g => [g.id, g]));
	const paths = new Map(map.nodes.map(n => [n.id, n.paths]));
	const links = orderedLinks(bodies.keys(), map.edges)
		.filter(({ from, to }) => !parents.has(from) && !parents.has(to))
		.map(({ from, to, count }) => {
			const left = paths.get(from)!, right = paths.get(to)!;
			for (const a of left) for (const b of right) {
				for (let i = 1; i <= Math.min(a.length, b.length); i++) {
					let source = regions.get(a.at(-i)!.id), target = regions.get(b.at(-i)!.id);
					if (!source || !target || source === target || !source.mass || !target.mass) continue;
					if (source.id > target.id) [source, target] = [target, source];
					const weight = count / (left.length * right.length);
					const row = pulls.get(source) ?? new Map<Group, number>();
					row.set(target, (row.get(target) ?? 0) + weight);
					pulls.set(source, row);
				}
			}
			const sameSubject = !left.length || !right.length || left.some(a => right.some(b => a.at(-1) === b.at(-1)));
			return { source: bodies.get(from)!, target: bodies.get(to)!, distance: sameSubject ? 34 : 68, strength: 0.3 * Math.sqrt(Math.min(count, 5)) };
		});
	const regionalLinks = [...pulls].flatMap(([a, row]) => [...row].map(([b, count]) => ({
		a, b, strength: 0.22 * Math.log1p(count), spacing: 15 * (Math.sqrt(a.mass) + Math.sqrt(b.mass)),
	})));
	function cohesion(alpha: number) {
		for (const g of groups) {
			if (!g.mass) continue;
			g.x = g.y = g.dx = g.dy = 0;
			for (const p of g.members) { g.x += p.x * p.share; g.y += p.y * p.share; }
			g.x /= g.mass;
			g.y /= g.mass;
		}
		for (const { a, b, strength, spacing } of regionalLinks) {
			// Stop pulling once the two regions are neighbours.
			const distance = Math.hypot(b.x - a.x, b.y - a.y);
			const gap = distance - spacing;
			if (gap <= 0) continue;
			const pull = strength * gap / distance;
			const dx = (b.x - a.x) * pull, dy = (b.y - a.y) * pull;
			a.dx += dx; a.dy += dy;
			b.dx -= dx; b.dy -= dy;
		}
		for (const g of groups) {
			if (!g.mass) continue;
			for (const p of g.members) {
				p.vx += ((g.x - p.x) * g.strength + g.dx / g.mass) * alpha * p.share;
				p.vy += ((g.y - p.y) * g.strength + g.dy / g.mass) * alpha * p.share;
			}
		}
	}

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
