import { smooth, type MapLink, type MapNode, type Position } from "@/src/core";
import type { Frame, ScreenNode } from "./graph-scene.ts";

// Only knowledge points have a screen projection that can separate from their
// parent on zoom. Forks are geometry, never extra nodes in the knowledge map.
type Point = Position & { u?: number; v?: number; incoming?: number };
type Endpoint = Point & Pick<MapNode, "paths"> & { branch?: DetailBranch };
type DetailBranch = Point & { bend: number };

// Measure sideways pressure once in layout coordinates. Opposite neighbours
// cancel out, leaving an unobstructed or symmetric branch straight.
export function detailBranch(parent: Position, child: Position, nodes: readonly (Position & Pick<MapNode, "data">)[]): DetailBranch {
	const dx = child.x - parent.x, dy = child.y - parent.y;
	const length2 = dx * dx + dy * dy;
	let pressure = 0;
	for (const n of nodes) {
		if (!length2 || n === parent || n === child || n.data.inline) continue;
		const x = n.x - parent.x, y = n.y - parent.y;
		const along = (x * dx + y * dy) / length2;
		if (along <= 0 || along >= 1) continue;
		const side = (y * dx - x * dy) / length2;
		if (Math.abs(side) >= 1) continue;
		pressure -= Math.sign(side) * (1 - Math.abs(side)) ** 2 * 4 * along * (1 - along) * (1 + n.data.weight);
	}
	return { x: 0, y: 0, bend: 0.45 * Math.tanh(pressure) };
}

// The visible edge is the first t of the same quadratic followed by the tip.
export function projectBranch(branch: DetailBranch, parent: { u: number; v: number }, tip: { u: number; v: number }, t: number) {
	const dx = (tip.u - parent.u) * t, dy = (tip.v - parent.v) * t;
	branch.u = parent.u + dx / 2 - dy * branch.bend;
	branch.v = parent.v + dy / 2 + dx * branch.bend;
	tip.u = parent.u + dx - 2 * (1 - t) * dy * branch.bend;
	tip.v = parent.v + dy + 2 * (1 - t) * dx * branch.bend;
}
export type RoadLink = MapLink & { parts: RoadSegment[] };
export type RoadSegment = {
	a: Point;
	b: Point;
	control?: Position;
	exit?: Position;
	links: RoadLink[];
	count: number;
};
export type RoadView = { u: number; v: number; z: number };
export type PreparedRoads = {
	segments: RoadSegment[];
	routes: Map<MapLink, RoadLink>;
	hoverHighlights: Map<RoadSegment, number>;
	layer?: CanvasRenderingContext2D;
};

type Corridor = {
	dx: number;
	dy: number;
	length: number;
	depth: number;
	along(p: Position): number;
	across(p: Position): number;
	offset: number;
	first: number;
	last: number;
	branches: Map<Endpoint, MapNode["parents"]>;
	rows: { a: Endpoint; b: Endpoint; link: MapLink }[];
};

// Group only real links between the two branches below their common ancestor.
// Unrelated journeys through the same regions still need different directions.
export function prepareRoads(links: readonly MapLink[], get: ReadonlyMap<string, Endpoint>): PreparedRoads {
	const regions = new Map<string, Corridor[]>();
	const segments: RoadSegment[] = [];
	const routes = new Map<MapLink, RoadLink>();
	function segment(a: Point, b: Point, control?: Position, exit?: Position): RoadSegment {
		const s = { a, b, control, exit, links: [], count: 0 };
		segments.push(s);
		return s;
	}
	function use(link: MapLink, ...parts: RoadSegment[]) {
		const route = { ...link, parts };
		routes.set(link, route);
		for (const part of parts) {
			part.count += link.count;
			part.links.push(route);
		}
	}
	for (const link of links) {
		let a = get.get(link.from)!, b = get.get(link.to)!;
		if (a.branch || b.branch) {
			use(link, segment(a, b, a.branch ?? b.branch));
			continue;
		}
		// Choose the deepest shared branch for this link. Keep the actual
		// endpoints so animated positions and focus still follow one point.
		let ap = a.paths[0] ?? [], bp = b.paths[0] ?? [], common = 0;
		for (const left of a.paths) for (const right of b.paths) {
			let depth = 0;
			while (depth < Math.min(left.length, right.length) && left.at(-1-depth) === right.at(-1-depth)) depth++;
			if (depth > common) { ap = left; bp = right; common = depth; }
		}
		const local = ap[0]?.data.kind === "leaf" && ap[0] === bp[0];
		const left = (local ? ap[0] : ap.at(-common-1))?.id, right = (local ? bp[0] : bp.at(-common-1))?.id;
		const length = Math.hypot(a.x - b.x, a.y - b.y);
		if (!left || !right || length < 60) {
			use(link, segment(a, b));
			continue;
		}
		const key = left < right ? left + "\0" + right : right + "\0" + left;
		const depth = local ? ap.length : common + 1;
		if (left > right) { [a, b] = [b, a]; [ap, bp] = [bp, ap]; }
		const corridors = regions.get(key) ?? [];
		regions.set(key, corridors);
		const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length;
		let route = corridors.find(r => {
			const dot = r.dx * dx + r.dy * dy;
			if (local ? Math.abs(dot) < 0.92 : dot < 0.82) return false;
			const start = dot < 0 ? b : a, end = dot < 0 ? a : b;
			const overlap = Math.min(r.last, r.along(end)) - Math.max(r.first, r.along(start));
			const shorter = Math.min(length, r.length);
			return overlap > (local ? 0.55 : 0.44) * shorter &&
				Math.abs(r.across(a) + r.across(b) - r.offset) < (local ? 0.6 : 0.75) * shorter;
		});
		if (!route) {
			const along = (p: Position) => dx * p.x + dy * p.y;
			const across = (p: Position) => dx * p.y - dy * p.x;
			route = {
				dx, dy, length, along, across, depth, branches: new Map(),
				offset: across(a) + across(b), first: along(a), last: along(b), rows: [],
			};
			corridors.push(route);
		}
		route.branches.set(a, ap);
		route.branches.set(b, bp);
		if (local && route.along(a) > route.along(b)) [a, b] = [b, a];
		route.first = Math.max(route.first, route.along(a));
		route.last = Math.min(route.last, route.along(b));
		route.rows.push({ a, b, link });
	}

	for (const corridors of regions.values()) {
		for (const { rows, dx, dy, first, last, along, across, depth, branches } of corridors) {
			if (rows.length === 1) {
				const { link, a, b } = rows[0]!;
				use(link, segment(a, b));
				continue;
			}
			// Each feeder meets the corridor tangentially. Use only the shared
			// span, so no feeder has to turn back.
			const lateral = rows.reduce((sum, { a, b }) => sum + across(a) + across(b), 0) / (2 * rows.length);
			const at = (t: number) => {
				const distance = first + (last - first) * t;
				return { x: dx * distance - dy * lateral, y: dy * distance + dx * lateral };
			};
			const start = at(0.22), end = at(0.78);
			const trunk = segment(start, end);
			// Walk down each side of the hierarchy. A branch earns its own
			// stretch only when it has separate endpoints and room to merge.
			function feeders(side: "a" | "b", junction: Point, sign: number) {
				const paths = new Map<Endpoint, RoadSegment[]>();
				function branch(nodes: Endpoint[], index: number, join: Point, shared: RoadSegment[]) {
					if (nodes.length === 1 || nodes.every(n => branches.get(n)!.length <= index)) {
						for (const n of nodes) {
							const reach = (along(join) - along(n)) * 0.4;
							const control = { x: join.x - dx * reach, y: join.y - dy * reach };
							paths.set(n, [segment(n, join, control), ...shared]);
						}
						return;
					}
					const groups = new Map<string | undefined, Endpoint[]>();
					for (const n of nodes) {
						const group = branches.get(n)!.at(-index - 1)?.id;
						const members = groups.get(group) ?? [];
						members.push(n);
						groups.set(group, members);
					}
					for (const items of groups.values()) {
						const room = Math.min(...items.map(n => sign * (along(join) - along(n))));
						if (groups.size === 1 || items.length < 2 || room < 65) {
							branch(items, index + 1, join, shared);
							continue;
						}
						const shift = (items.reduce((sum, n) => sum + across(n), 0) / items.length - across(join)) * 0.48;
						const run = sign * room * 0.5;
						const fork = { x: join.x - dx * run - dy * shift, y: join.y - dy * run + dx * shift };
						const part = segment(
							fork, join,
							{ x: fork.x + dx * run / 3, y: fork.y + dy * run / 3 },
							{ x: join.x - dx * run / 3, y: join.y - dy * run / 3 },
						);
						branch(items, index + 1, fork, [part, ...shared]);
					}
				}
				branch([...new Set(rows.map(r => r[side]))], depth, junction, []);
				return paths;
			}
			const sources = feeders("a", start, 1), targets = feeders("b", end, -1);
			for (const { a, b, link } of rows) use(link, ...sources.get(a)!, trunk, ...targets.get(b)!.toReversed());
		}
	}
	// Each feeder runs towards b. Continue the widest stroke at a fork.
	for (const part of segments) if (part.control) part.b.incoming = Math.max(part.b.incoming ?? 0, part.count);
	return { segments, routes, hoverHighlights: new Map() };
}

const projection = (view: RoadView) => ({
	x: (p: Point) => p.u ?? view.u + view.z * p.x,
	y: (p: Point) => p.v ?? view.v + view.z * p.y,
});

// Follow the routed path from the focused end to its first viewport exit.
export function routeExit(link: RoadLink, source: Point, view: RoadView, inside: (x: number, y: number) => boolean) {
	const { x, y } = projection(view);
	let node = source;
	for (const part of link.parts[0]!.a === source ? link.parts : link.parts.toReversed()) {
		const { a, b, control, exit } = part;
		const next = node === a ? b : a;
		if (!inside(x(next), y(next))) {
			const coord = (read: (p: Point) => number, t: number) => {
				const s = 1 - t;
				if (!control) return s * read(a) + t * read(b);
				if (!exit) return s * s * read(a) + 2 * s * t * read(control) + t * t * read(b);
				return s ** 3 * read(a) + 3 * s * t * (s * read(control) + t * read(exit)) + t ** 3 * read(b);
			};
			let lo = node === a ? 0 : 1, hi = 1 - lo;
			for (let i = 0; i < 16; i++) {
				const mid = (lo + hi) / 2;
				if (inside(coord(x, mid), coord(y, mid))) lo = mid;
				else hi = mid;
			}
			return { part, x: coord(x, hi), y: coord(y, hi) };
		}
		node = next;
	}
}

type Stroke = { width: number; color: string };

// Shared spans are straight or cubic with parallel end tangents. Blend both
// width and colour into the feeder along the same centreline as hover.
function ribbon(
	ctx: CanvasRenderingContext2D,
	x: number, y: number, u: number, v: number, tx: number, ty: number,
	road: Stroke, start: Stroke, end: Stroke,
) {
	const dx = u - x, dy = v - y;
	const fade = Math.min(0.45, 22 / Math.hypot(dx, dy));
	const paint = ctx.createLinearGradient(x, y, u, v);
	paint.addColorStop(0, start.color);
	paint.addColorStop(fade, road.color);
	paint.addColorStop(1 - fade, road.color);
	paint.addColorStop(1, end.color);
	ctx.fillStyle = paint;
	ctx.beginPath();
	function edge(t: number, side: number) {
		const f = smooth(t), slope = 6 * t * (1 - t);
		const vx = tx + (dx - tx) * slope, vy = ty + (dy - ty) * slope;
		const width = road.width
			+ (start.width - road.width) * smooth(1 - t / fade)
			+ (end.width - road.width) * smooth(1 - (1 - t) / fade);
		const speed = Math.hypot(vx, vy);
		const r = side * width / (2 * speed);
		// Overlap the antialiased ends by one pixel to avoid a dark seam.
		const pad = (t === 0 ? -0.5 : t === 1 ? 0.5 : 0) / speed;
		ctx.lineTo(
			x + tx * t + (dx - tx) * f - vy * r + vx * pad,
			y + ty * t + (dy - ty) * f + vx * r + vy * pad,
		);
	}
	const steps = Math.ceil(Math.sqrt(Math.hypot(dx - tx, dy - ty) * 4)) + 1;
	for (const side of [1, -1]) {
		const at = (t: number) => edge(side === 1 ? t : 1 - t, side);
		for (let i = 0; i < 6; i++) at(fade * i / 6);
		for (let i = 0; i < steps; i++) at(fade + (1 - 2 * fade) * i / steps);
		for (let i = 0; i <= 6; i++) at(1 - fade * (1 - i / 6));
	}
	ctx.fill();
}

type DrawOptions = {
	view: Frame;
	get: ReadonlyMap<string, ScreenNode>;
	roads: PreparedRoads;
	highlights: ReadonlyMap<ScreenNode, number>;
	focusFor(node: ScreenNode): { members: ReadonlySet<string>; links: readonly MapLink[] };
	pointer?: Position | null;
	delta: number;
	reduced: boolean;
	dark: boolean;
	edge: string;
};

export function drawConnections(
	scene: CanvasRenderingContext2D,
	{ view, get, roads, highlights, focusFor, pointer, delta, reduced, dark, edge }: DrawOptions,
) {
	const lit = new Map<ScreenNode, number>();
	const active = new Map<RoadSegment, number>();
	function lightRoute(route: RoadLink, intensity: number) {
		for (const part of route.parts) active.set(part, Math.max(active.get(part) ?? 0, intensity));
	}
	for (const [target, value] of highlights) {
		if (!target.hit) continue;
		const intensity = smooth(value);
		const focus = focusFor(target);
		for (const id of focus.members) {
			const n = target.ids.has(id) ? target : get.get(id);
			if (n) lit.set(n, Math.max(lit.get(n) ?? 0, intensity));
		}
		for (const link of focus.links) lightRoute(roads.routes.get(link)!, intensity);
	}
	if (!roads.segments.length) return { lit, animate: false };

	// Take the strongest coverage at forks instead of adding opacity. Screen
	// on dark, multiply on light, both with a neutral background.
	const layer = roads.layer ??= document.createElement("canvas").getContext("2d", { alpha: false })!;
	if (layer.canvas.width !== scene.canvas.width) layer.canvas.width = scene.canvas.width;
	if (layer.canvas.height !== scene.canvas.height) layer.canvas.height = scene.canvas.height;
	layer.resetTransform();
	layer.globalCompositeOperation = "source-over";
	layer.fillStyle = dark ? "#000" : "#fff";
	layer.fillRect(0, 0, layer.canvas.width, layer.canvas.height);
	const transform = scene.getTransform();
	layer.setTransform(transform);
	layer.globalCompositeOperation = dark ? "lighten" : "darken";
	layer.lineCap = "round";

	const { x: X, y: Y } = projection(view);
	const W = layer.canvas.width / transform.a, H = layer.canvas.height / transform.d;
	const width = view.scale.edgeWidth;
	const margin = Math.max(5, 2 * width);
	// Local lines inherit the theme's muted text colour. The opaque layer
	// starts at black for screen and white for multiply.
	const muted = parseInt(edge.slice(1), 16);
	const shared = dark ? 0xabe6ff : 0x001954;
	function ink(color: number, opacity: number) {
		const channel = (v: number) => Math.round(dark ? v * opacity : 255 - (255 - v) * opacity);
		return `rgb(${channel(color >> 16)},${channel(color >> 8 & 255)},${channel(color & 255)})`;
	}
	const styles = new Map<number, Stroke>();
	function style(count: number) {
		let pen = styles.get(count);
		if (!pen) {
			const { width, opacity } = view.scale.road(count);
			pen = { width, color: ink(count === 1 ? muted : shared, opacity) };
			styles.set(count, pen);
		}
		return pen;
	}
	const localColor = ink(muted, view.scale.localOpacity);
	let hovered: RoadSegment | undefined, tolerance = 5;
	function stroke(ctx: CanvasRenderingContext2D, part: RoadSegment, intensity = 0) {
		const { a, b, control, exit, count } = part;
		const x = X(a), y = Y(a), u = X(b), v = Y(b);
		if (x === u && y === v) return;
		const cx = control ? X(control) : x, cy = control ? Y(control) : y;
		const ex = exit ? X(exit) : u, ey = exit ? Y(exit) : v;
		// The Bézier curve cannot leave its control polygon's bounds.
		const left = Math.min(x, u, cx, ex), right = Math.max(x, u, cx, ex);
		const top = Math.min(y, v, cy, ey), bottom = Math.max(y, v, cy, ey);
		if (left > W + margin || right < -margin || top > H + margin || bottom < -margin) return;
		const test = pointer && !intensity && tolerance > 0 &&
			pointer.x >= left - tolerance && pointer.x <= right + tolerance &&
			pointer.y >= top - tolerance && pointer.y <= bottom + tolerance;
		const road = style(count);
		const start = style(a.incoming ?? count), end = control ? road : style(b.incoming ?? count);
		const taper = !intensity && (start !== road || end !== road);
		if (taper) {
			// Cubic control points lie one third along the common tangent.
			ribbon(ctx, x, y, u, v, exit ? 3 * (cx - x) : u - x, exit ? 3 * (cy - y) : v - y, road, start, end);
			if (!test) return;
		}
		ctx.beginPath();
		ctx.moveTo(x, y);
		if (exit) ctx.bezierCurveTo(cx, cy, ex, ey, u, v);
		else if (control) ctx.quadraticCurveTo(cx, cy, u, v);
		else ctx.lineTo(u, v);
		if (!taper) {
			ctx.globalAlpha = intensity ? 0.86 * intensity : 1;
			ctx.lineWidth = intensity ? Math.max(2.7 * width, road.width + 0.55 * width) : road.width;
			ctx.strokeStyle = intensity ? (dark ? "#e5fff9" : "#005749") : count === 1 && !control ? localColor : road.color;
			ctx.stroke();
		}
		// Hit-test the actual curve in device pixels, preferring the closest stroke.
		if (!pointer || !test) return;
		while (tolerance > 0) {
			ctx.lineWidth = 2 * tolerance;
			if (!ctx.isPointInStroke(pointer.x * transform.a, pointer.y * transform.d)) break;
			hovered = part;
			tolerance -= tolerance > 1 ? 1 : 0.25;
		}
	}
	const external = (link: MapLink) => get.get(link.from)!.owner !== get.get(link.to)!.owner;
	for (const part of roads.segments) {
		if (part.links.some(external)) stroke(layer, part);
	}
	scene.save();
	scene.resetTransform();
	scene.globalAlpha = 1;
	scene.globalCompositeOperation = dark ? "screen" : "multiply";
	scene.drawImage(layer.canvas, 0, 0);
	scene.restore();

	const { hoverHighlights } = roads;
	if (hovered && !hoverHighlights.has(hovered)) hoverHighlights.set(hovered, 0);
	let animate = false;
	for (const [part, value] of hoverHighlights) {
		const entering = part === hovered;
		const step = reduced ? 1 : delta / (entering ? 180 : 250);
		const next = entering ? Math.min(1, value + step) : value - step;
		if (next <= 0) {
			hoverHighlights.delete(part);
			continue;
		}
		hoverHighlights.set(part, next);
		animate ||= next < 1;
		const strength = smooth(next);
		for (const route of part.links) {
			if (!external(route)) continue;
			lightRoute(route, 0.69 * strength);
			for (const id of [route.from, route.to]) {
				const node = get.get(id)!.owner;
				lit.set(node, Math.max(lit.get(node) ?? 0, 0.76 * strength));
			}
		}
		if (part.links.some(external)) active.set(part, Math.max(active.get(part) ?? 0, 0.89 * strength));
	}
	scene.save();
	scene.lineCap = "butt";
	for (const [part, intensity] of active) stroke(scene, part, intensity);
	scene.restore();
	return { lit, animate };
}
