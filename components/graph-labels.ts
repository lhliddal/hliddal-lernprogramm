import type { GraphCombo, Position } from "@/src/core";
import { routeExit } from "./graph-roads.ts";
import type { CanvasData } from "./graph-canvas.ts";
import type { Frame, Neighbors, ScreenNode } from "./graph-scene.ts";

type Anchor = {
	id: string; label: string; font: string; focusFont: string; halfWidth: number; halfHeight: number;
	point?: ScreenNode; group?: GraphCombo; x: number; y: number;
};
type Candidate = {
	anchor: Anchor; opacity: number; rank: number; neighbor?: boolean; exit?: Position;
};
type Arrow = "left" | "right" | "up" | "down";
type Caption = Position & {
	alpha: number; target: number; color: string; text?: string; font?: string; maxWidth?: number; slot?: number; arrow?: Arrow;
};
type Box = [number, number, number, number];

// Keep geographic order. Average a top-down and a bottom-up sweep so
// neighbours share the displacement. Ease the gap away as they separate.
function subjectRows(subjects: Anchor[], left: number, top: number, right: number, bottom: number) {
	const rows = subjects.sort((a, b) => a.y - b.y).map(a => {
		const w = Math.min(a.halfWidth, (right - left) / 2);
		const x = Math.max(left + w, Math.min(right - w, a.x));
		const y = Math.max(top + a.halfHeight, Math.min(bottom - a.halfHeight, a.y));
		return { a, x, y, w, h: a.halfHeight, up: y, down: y };
	});
	function sweep(order: typeof rows, direction: 1 | -1) {
		const key = direction === 1 ? "down" : "up";
		for (const [i, row] of order.entries()) {
			for (let j = 0; j < i; j++) {
				const other = order[j]!;
				const gap = Math.abs(row.x - other.x) - row.w - other.w;
				const separation = row.h + other.h - Math.max(0, gap);
				const deficit = separation - direction * (row[key] - other[key]);
				if (deficit > 0) row[key] += direction * deficit;
			}
		}
	}
	sweep(rows, 1);
	sweep(rows.toReversed(), -1);
	const placed = rows.map(r => ({ ...r, y: (r.up + r.down) / 2 }));
	const lift = Math.max(0, ...placed.map(r => r.y + r.h - bottom));
	const drop = Math.max(0, ...placed.map(r => top + r.h - r.y));
	return new Map(placed.map(r => [r.a, { x: r.x, y: r.y + drop - lift, w: r.w }]));
}

/** Ordinary labels use fixed anchors. Focus and neighbour labels can move
 * around their point. Neighbours can also follow roads to the viewport edge. */
export class MapLabels {
	private anchors = new Map<string, Anchor>();
	private captions = new Map<Anchor, Caption>();

	constructor(
		private ctx: CanvasRenderingContext2D, private data: CanvasData, private nodes: ScreenNode[],
		groups: GraphCombo[], private centers: Map<string, Position>, private inks: Map<string, string>,
		private reduced: boolean,
	) {
		const { settings, fontFamily } = data;
		const add = (id: string, label: string, pos: Position, point?: ScreenNode, group?: GraphCombo) => {
			const subject = group?.data.labelDepth === 0;
			const size = point ? 13 * settings.labelSize / 3 : (subject ? 26 : 17) * settings.clusterLabelSize / 14;
			ctx.font = `${point ? 400 : subject ? 700 : 600} ${size}px ${fontFamily}`;
			const halfWidth = ctx.measureText(label).width / 2 + (subject ? 4 : 9);
			this.anchors.set(id, { id, label, font: ctx.font, focusFont: `650 ${size * 1.14}px ${fontFamily}`,
				halfWidth, halfHeight: size * 0.68, point, group, x: pos.x, y: pos.y });
		};
		for (const n of nodes) add(n.id, n.data.label, n, n);
		if (settings.clusterLabels) for (const g of groups) {
			if (g.data.labelDepth !== undefined) add(g.id, g.data.label, centers.get(g.id)!, undefined, g);
		}
	}

	headingAt(p: Position) {
		for (const [a, c] of this.captions) {
			if (a.group && c.alpha > 0.35 && Math.abs(a.x + c.x - p.x) <= a.halfWidth && Math.abs(a.y + c.y - p.y) <= a.halfHeight)
				return { x: a.x, y: a.y };
		}
	}

	paint(view: Frame, point: ScreenNode | undefined, neighbors: Neighbors, lit: Map<ScreenNode, number>, delta: number, locked: ScreenNode | undefined, focusInk: string) {
		const { ctx, captions, data: { settings, colors } } = this;
		const { scale } = view;
		const adjacent = [...neighbors.keys()];
		const visible = this.nodes.filter(n => n.hit);
		const boxes: Box[] = [];
		const left = 6, top = Math.min(51, view.h * 0.12), right = view.w - 6, bottom = view.h - Math.min(152, view.h * 0.22);
		const inside = (x: number, y: number) => x >= left && x <= right && y >= top && y <= bottom;
		const free = (u: number, v: number, w: number, h: number, pad: number) =>
			!boxes.some(([a, b, c, d]) => u + w + pad > a && u - w - pad < c && v + h + pad > b && v - h - pad < d);
		if (point) boxes.push([point.u - 11, point.v - 11, point.u + 11, point.v + 11]);
		if (locked && locked !== point) boxes.push([locked.u - 11, locked.v - 11, locked.u + 11, locked.v + 11]);

		const sparse = this.nodes.length <= 8;
		const labels: Candidate[] = [];
		const subjects: Anchor[] = [];
		for (const [n, { link, source }] of neighbors) {
			if (n === locked) continue;
			let exit: Position | undefined;
			if (!inside(n.u, n.v)) {
				if (!point || !inside(point.u, point.v)) continue;
				exit = routeExit(link, source, view, inside);
				if (!exit) continue;
			}
			labels.push({ anchor: this.anchors.get(n.id)!, neighbor: true, opacity: n.split, rank: 30 + n.data.weight, exit });
		}
		for (const a of this.anchors.values()) {
			const n = a.point, g = a.group?.data;
			const kept = captions.get(a)?.target;
			if (n) {
				a.x = n.u;
				a.y = n.v;
				if (n === point || n === locked) {
					labels.push({ anchor: a, opacity: 1, rank: n === locked ? 101 : 100 });
					continue;
				}
				if (!n.hit || neighbors.has(n)) continue;
				const opacity = n.data.detail ? n.split : sparse ? 1 : scale.labelOpacity(n.data);
				if (opacity > 0.01) labels.push({ anchor: a, opacity, rank: (sparse ? 30 : kept ? 10 : 0) + n.data.weight });
			} else if (g) {
				const center = this.centers.get(a.id)!;
				a.x = view.u + view.z * center.x;
				a.y = view.v + view.z * center.y;
				const opacity = scale.labelOpacity(g);
				if (scale.level === 0 && g.labelDepth === 0) {
					if (a.x >= 0 && a.x <= view.w && a.y >= 0 && a.y <= view.h) subjects.push(a);
					continue;
				}
				const rank = (g.labelDepth === 0 ? 24 : kept ? 13 : 3) + g.members.length / this.nodes.length;
				if (opacity > 0.01) labels.push({ anchor: a, opacity, rank });
			}
		}
		for (const c of captions.values()) c.target = 0;
		const relatedInk = colors.clusterLightness.label > 50 ? "#baffef" : "#005749";
		for (const [a, { x, y, w }] of subjectRows(subjects, left, top, right, bottom)) {
			boxes.push([x - w, y - a.halfHeight, x + w, y + a.halfHeight]);
			captions.set(a, { alpha: captions.get(a)?.alpha ?? 0, target: 1, color: this.inks.get(a.id) ?? colors.hoverText,
				x: x - a.x, y: y - a.y, maxWidth: Math.max(1, right - left - 8) });
		}
		labels.sort((a, b) => b.rank - a.rank);
		for (const { anchor: a, opacity, neighbor, exit } of labels) {
			const n = a.point;
			const prev = captions.get(a);
			const w = a.halfWidth + (exit ? 9 : 0), h = a.halfHeight;
			let u = a.x + (n ? w + 3 : 0), v = a.y;
			let arrow: Arrow | undefined, slot: number | undefined;
			if (n && (n === point || n === locked)) {
				const extra = n.ids.size - 1;
				const text = extra > 0 ? `${a.label} · +${extra}` : a.label;
				ctx.font = a.focusFont;
				const h = a.halfHeight * 1.14;
				const edge = view.inspectorLeft && n.u < view.inspectorLeft ? view.inspectorLeft : view.w;
				const maxWidth = Math.max(1, edge - 24);
				const hw = Math.min(maxWidth, ctx.measureText(text).width) / 2 + 3;
				const gap = Math.max(12, n.radius + 6);
				const dx = hw + gap, dy = h + gap;
				const limit = (x: number) => Math.min(edge - hw - 6, Math.max(hw + 6, x));
				const positions: [number, number][] = [
					[n.u + dx, n.v], [n.u - dx, n.v],
					[limit(n.u), n.v - dy], [limit(n.u), n.v + dy],
				];
				const fits = ([x, y]: [number, number]) => x - hw >= 6 && x + hw <= edge - 6 &&
					y - h >= 4 && y + h <= view.h - 4 && free(x, y, hw, h, 0);
				slot = [prev?.slot, 0, 1, 2, 3].find(i => i !== undefined && fits(positions[i]!));
				if (slot !== undefined) {
					[u, v] = positions[slot]!;
				} else {
					u = limit(n.u);
					v = n.v > view.h / 2 ? Math.max(h + 4, n.v - dy) : Math.min(view.h - h - 4, n.v + dy);
				}
				boxes.push([u - hw, v - h, u + hw, v + h]);
				captions.set(a, { alpha: prev?.alpha ?? 0, target: opacity, color: focusInk,
					text, font: a.focusFont, maxWidth, slot, x: u - a.x, y: v - a.y });
				continue;
			}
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
				const pad = prev || a.group?.data.labelDepth === 0 ? 0 : n ? scale.labelGap : 5;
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
			ctx.font = c.font ?? a.font;
			ctx.globalAlpha = c.alpha;
			ctx.fillStyle = !c.font && a.point && lit.has(a.point) ? relatedInk : c.color;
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
			ctx.strokeText(c.text ?? a.label, x, y, c.maxWidth);
			ctx.fillText(c.text ?? a.label, x, y, c.maxWidth);
		}
		return animate;
	}
}
