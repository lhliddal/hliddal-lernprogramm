import { labelOpacity, smooth, type GraphCombo, type Position } from "@/src/core";
import { routeExit } from "./graph-roads.ts";
import type { CanvasData } from "./graph-canvas.ts";
import type { Frame, Neighbors, ScreenNode } from "./graph-scene.ts";

type Anchor = {
	id: string; label: string; font: string; halfWidth: number; halfHeight: number;
	point?: ScreenNode; group?: GraphCombo; x: number; y: number;
};
type Candidate = {
	anchor: Anchor; opacity: number; rank: number; neighbor?: boolean; exit?: Position;
};
type Arrow = "left" | "right" | "up" | "down";
type Caption = Position & {
	alpha: number; target: number; color: string; slot?: number; arrow?: Arrow;
};
type Box = [number, number, number, number];

/** Fixed anchors for ordinary labels. Only direct neighbours can use a
 * different side or follow their street to the edge of the viewport. */
export class MapLabels {
	private anchors = new Map<string, Anchor>();
	private captions = new Map<Anchor, Caption>();

	constructor(
		private ctx: CanvasRenderingContext2D, private data: CanvasData, private nodes: ScreenNode[],
		groups: GraphCombo[], private centers: Map<string, Position>, private inks: Map<string, string>,
		private tip: HTMLElement, private reduced: boolean,
	) {
		const { settings, fontFamily } = data;
		const add = (id: string, label: string, pos: Position, point?: ScreenNode, group?: GraphCombo) => {
			const subject = group?.data.labelDepth === 0;
			const size = point ? 13 * settings.labelSize / 3 : (subject ? 26 : 17) * settings.clusterLabelSize / 14;
			ctx.font = `${point ? 400 : subject ? 700 : 600} ${size}px ${fontFamily}`;
			const halfWidth = ctx.measureText(label).width / 2 + (subject ? 4 : 9);
			this.anchors.set(id, { id, label, font: ctx.font, halfWidth, halfHeight: size * 0.68, point, group, x: pos.x, y: pos.y });
		};
		for (const n of nodes) add(n.id, n.data.label, n, n);
		if (settings.clusterLabels) for (const g of groups) {
			if (g.data.labelDepth !== undefined) add(g.id, g.data.label, centers.get(g.id)!, undefined, g);
		}
	}

	headingAt(p: Position) {
		for (const [a, c] of this.captions) {
			if (a.group && c.alpha > 0.35 && Math.abs(a.x - p.x) <= a.halfWidth && Math.abs(a.y - p.y) <= a.halfHeight)
				return { x: a.x, y: a.y };
		}
	}

	private tooltip(point: ScreenNode, adjacent: ScreenNode[], boxes: Box[], view: Frame) {
		const { tip } = this;
		const { u, v, ids } = point;
		const text = point.data.label + (ids.size > 1 ? ` · +${ids.size - 1} weitere im selben Thema` : "");
		if (tip.textContent !== text) tip.textContent = text;
		const w = tip.offsetWidth, h = tip.offsetHeight;
		const spots = [];
		for (const y of [v - h - 12, v + 12]) {
			if (y < 6 || y + h > view.h - 6) continue;
			for (const x of [u + 12, u - w - 12]) {
				if (x < 6 || x + w > view.w - 6) continue;
				const covered = adjacent.filter(n => n.u > x - 8 && n.u < x + w + 8 && n.v > y - 10 && n.v < y + h + 10);
				spots.push({ x, y, count: covered.length });
			}
		}
		const { x, y } = spots.sort((a, b) => a.count - b.count)[0] ?? {
			x: Math.max(6, Math.min(view.w - w - 6, u + 12)), y: Math.max(6, v - h - 12),
		};
		tip.style.left = x + "px";
		tip.style.top = y + "px";
		boxes.push([u - 11, v - 11, u + 11, v + 11], [x, y, x + w, y + h]);
		this.captions.delete(this.anchors.get(point.id)!);
	}

	paint(view: Frame, point: ScreenNode | undefined, neighbors: Neighbors, lit: Map<ScreenNode, number>, delta: number, selected: string | null) {
		const { ctx, captions, data: { settings, colors } } = this;
		const { zoom, level } = view;
		const adjacent = [...neighbors.keys()];
		const visible = this.nodes.filter(n => n.hit);
		const boxes: Box[] = [];
		const left = 6, top = Math.min(51, view.h * 0.12), right = view.w - 6, bottom = view.h - Math.min(152, view.h * 0.22);
		const inside = (x: number, y: number) => x >= left && x <= right && y >= top && y <= bottom;
		const free = (u: number, v: number, w: number, h: number, pad: number) =>
			!boxes.some(([a, b, c, d]) => u + w + pad > a && u - w - pad < c && v + h + pad > b && v - h - pad < d);
		this.tip.hidden = !point || point.ids.has(selected ?? "");
		if (point && !this.tip.hidden) this.tooltip(point, adjacent, boxes, view);
		else if (point) {
			boxes.push([point.u - 11, point.v - 11, point.u + 11, point.v + 11]);
			this.captions.delete(this.anchors.get(point.id)!);
		}

		const sparse = this.nodes.length <= 8;
		const density = 1 / (1 + 3 * settings.labelZoom);
		const gap = 8 + 32 * (1 - density) * (1 - smooth((zoom - 6) / 12));
		const labels: Candidate[] = [];
		for (const [n, { link, source }] of neighbors) {
			let exit: Position | undefined;
			if (!inside(n.u, n.v)) {
				if (!point || !inside(point.u, point.v)) continue;
				exit = routeExit(link, source, view, inside);
				if (!exit) continue;
			}
			labels.push({ anchor: this.anchors.get(n.id)!, neighbor: true, opacity: 1, rank: 30 + n.data.weight, exit });
		}
		for (const a of this.anchors.values()) {
			const n = a.point, g = a.group?.data;
			const kept = captions.get(a)?.target;
			if (n) {
				a.x = n.u;
				a.y = n.v;
				if (n === point || !n.hit || neighbors.has(n)) continue;
				const opacity = sparse ? 1 : labelOpacity(n.data, level, density, zoom * 0.5 / settings.labelZoom);
				if (opacity > 0.01) labels.push({ anchor: a, opacity, rank: (sparse ? 30 : kept ? 10 : 0) + n.data.weight });
			} else if (g) {
				const center = this.centers.get(a.id)!;
				a.x = view.u + view.z * center.x;
				a.y = view.v + view.z * center.y;
				const opacity = labelOpacity(g, level, density, zoom);
				const rank = (g.labelDepth === 0 ? 24 : kept ? 13 : 3) + g.members.length / this.nodes.length;
				if (opacity > 0.01) labels.push({ anchor: a, opacity, rank });
			}
		}
		for (const c of captions.values()) c.target = 0;
		const relatedInk = colors.clusterLightness.label > 50 ? "#baffef" : "#005749";
		labels.sort((a, b) => b.rank - a.rank);
		for (const { anchor: a, opacity, neighbor, exit } of labels) {
			const n = a.point;
			const prev = captions.get(a);
			const w = a.halfWidth + (exit ? 9 : 0), h = a.halfHeight;
			let u = a.x + (n ? w + 3 : 0), v = a.y;
			let arrow: Arrow | undefined, slot: number | undefined;
			if (exit) {
				arrow = exit.x < left ? "left" : exit.x > right ? "right" : exit.y < top ? "up" : "down";
				if (2 * w > right - left) continue;
				u = Math.max(left + w, Math.min(right - w, exit.x));
				v = Math.max(top + h, Math.min(bottom - h, exit.y));
				const dir = v < view.h / 2 ? 1 : -1;
				const row = [0, 1, 2, -1, -2, 3, -3, 4, -4].map(i => v + i * dir * (2 * h + 5))
					.find(y => y >= top + h && y <= bottom - h && free(u, y, w, h, 2));
				if (row === undefined) continue;
				v = row;
			} else if (n && (neighbor || sparse)) {
				const dx = w + n.radius + 5, dy = h + n.radius + 6;
				const options: [number, number][] = [[dx, 0], [-dx, 0], [0, -dy], [0, dy]];
				const order = [0, 1, 2, 3];
				if (prev?.slot !== undefined) order.unshift(...order.splice(prev.slot, 1));
				slot = order.find(i => {
					const [ox, oy] = options[i]!, x = n.u + ox, y = n.v + oy;
					return inside(x - w, y - h) && inside(x + w, y + h) && free(x, y, w, h, 2) &&
						!adjacent.some(p => p !== n && Math.abs(p.u - x) < w && Math.abs(p.v - y) < h + 3);
				});
				if (slot === undefined) continue;
				u = n.u + options[slot]![0];
				v = n.v + options[slot]![1];
			} else {
				const pad = prev || a.group?.data.labelDepth === 0 ? 0 : n ? gap : 5;
				if (!inside(u - w, v - h) || !inside(u + w, v + h) || !free(u, v, w, h, pad)) continue;
				if (n && visible.some(p => p !== n && Math.abs(p.u - u) < w + (prev ? 0 : 6) && Math.abs(p.v - v) < (prev ? 9 : 13))) continue;
			}
			boxes.push([u - w, v - h, u + w, v + h]);
			captions.set(a, {
				alpha: prev?.alpha ?? 0, target: opacity, arrow, slot,
				color: neighbor ? relatedInk : this.inks.get(a.id) ?? colors.hoverText,
				x: arrow ? u : u - a.x, y: arrow ? v : v - a.y,
			});
		}
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.lineWidth = 4;
		ctx.strokeStyle = colors.background;
		ctx.lineJoin = "round";
		let animate = false;
		const f = this.reduced ? 1 : 1 - Math.exp(-delta / 65);
		for (const [a, c] of captions) {
			c.alpha += (c.target - c.alpha) * f;
			if (Math.abs(c.target - c.alpha) > 0.005) animate = true;
			else if (!c.target) { captions.delete(a); continue; }
			ctx.font = a.font;
			ctx.globalAlpha = c.alpha;
			ctx.fillStyle = a.point && lit.has(a.point) ? relatedInk : c.color;
			const x = c.arrow ? c.x : a.x + c.x, y = c.arrow ? c.y : a.y + c.y;
			if (c.arrow) {
				ctx.save();
				ctx.translate(x + (a.halfWidth + 1) * (c.arrow === "right" ? 1 : -1), y);
				ctx.rotate({ left: Math.PI, right: 0, up: -Math.PI / 2, down: Math.PI / 2 }[c.arrow]);
				const scale = Math.sqrt(settings.arrowLength / 2);
				ctx.scale(scale, scale);
				ctx.beginPath();
				ctx.moveTo(-3, -4);
				ctx.lineTo(2, 0);
				ctx.lineTo(-3, 4);
				ctx.stroke();
				ctx.strokeStyle = ctx.fillStyle;
				ctx.lineWidth = 2;
				ctx.stroke();
				ctx.restore();
			}
			ctx.strokeText(a.label, x, y);
			ctx.fillText(a.label, x, y);
		}
		return animate;
	}
}
