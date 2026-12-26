import {
	graphMap, prepareSplits, smooth, type GraphMap, type MapNode, type Position,
} from "@/src/core";
import { drawConnections, prepareRoads, type RoadLink, type RoadView } from "./graph-roads.ts";
import { regions } from "./graph-regions.ts";
import { MapLabels } from "./graph-labels.ts";
import type { CanvasData } from "./graph-canvas.ts";

/** World coordinates are the saved layout. Only u/v follow the camera,
 * the progressive split and the temporary reveal of direct neighbours. */
export interface ScreenNode extends MapNode, Position {
	u: number;
	v: number;
	split: number;
	mass: number;
	radius: number;
	hit: boolean;
	parent?: ScreenNode;
	owner: ScreenNode;
	ids: Set<string>;
}

export type Neighbors = Map<ScreenNode, { link: RoadLink; source: ScreenNode }>;
export type Frame = RoadView & { w: number; h: number; level: number; inspectorLeft?: number };
export const MAX_ZOOM = 128;

function screenNode(node: MapNode, p: Position): ScreenNode {
	const n = {
		...node, ...p, u: 0, v: 0, split: 1, mass: 1, radius: 0, hit: false,
		ids: new Set<string>(),
	} as ScreenNode;
	n.owner = n;
	return n;
}

function glowSprite() {
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = 160;
	const ctx = canvas.getContext("2d")!;
	const gradient = ctx.createRadialGradient(80, 80, 0, 80, 80, 80);
	gradient.addColorStop(0, "#c4c4c4");
	gradient.addColorStop(0.4, "#8c8c8c5c");
	gradient.addColorStop(1, "#80808000");
	ctx.fillStyle = gradient;
	ctx.fillRect(0, 0, 160, 160);
	return canvas;
}

export class GraphScene {
	readonly map: GraphMap;
	readonly nodes: ScreenNode[];
	readonly get: Map<string, ScreenNode>;
	readonly labels: MapLabels;
	private readonly ordered: ScreenNode[];
	private readonly roads;
	private readonly areas;
	private readonly glow = glowSprite();
	private readonly highlights = new Map<ScreenNode, number>();
	private readonly reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	private last = 0;

	constructor(private ctx: CanvasRenderingContext2D, private data: CanvasData, positions: Map<string, Position>) {
		const map = this.map = graphMap(data.snapshot, data.visible);
		this.nodes = map.nodes.map(n => screenNode(n, positions.get(n.id)!));
		this.get = new Map(this.nodes.map(n => [n.id, n]));
		this.ordered = prepareSplits({ nodes: this.nodes, bases: map.bases });
		this.roads = prepareRoads(map.edges, this.get);
		this.areas = regions(map, this.get, data.colors, data.settings.regions);
		this.labels = new MapLabels(ctx, data, this.nodes, map.combos, this.areas.centers, this.areas.inks, this.reduced);
	}

	private project(view: Frame, dragged?: ScreenNode, revealed?: string) {
		for (const n of this.ordered) {
			n.u = view.u + view.z * n.x;
			n.v = view.v + view.z * n.y;
			n.mass = n.split = 1;
			n.ids.clear();
			const a = n.parent;
			if (a && n !== dragged && n.id !== revealed) {
				const distance = Math.hypot(n.x - a.x, n.y - a.y) * view.z;
				const spacing = 1.6 - 0.9 * n.data.weight;
				n.split = smooth((Math.max(distance / spacing, 27 * view.zoom / MAX_ZOOM) - 12) / 15);
				n.u = a.u + (n.u - a.u) * n.split;
				n.v = a.v + (n.v - a.v) * n.split;
			}
			n.owner = a && n.split <= 0.25 ? a.owner : n;
			n.owner.ids.add(n.id);
			n.hit = n.owner === n && n.u >= -12 && n.v >= -12 && n.u <= view.w + 12 && n.v <= view.h + 12;
		}
		for (let i = this.ordered.length - 1; i >= 0; i--) {
			const n = this.ordered[i]!;
			if (n.parent) n.parent.mass += (1 - n.split) * n.mass;
		}
	}

	pick(pointer: Position) {
		let distance = 12, best: ScreenNode | undefined;
		for (const n of this.nodes) {
			if (!n.hit) continue;
			const d = Math.hypot(n.u - pointer.x, n.v - pointer.y);
			if (d < distance) { distance = d; best = n; }
		}
		return best;
	}

	regionInk(id: string) {
		for (const region of this.get.get(id)?.parents ?? []) {
			const ink = this.areas.inks.get(region.id);
			if (ink) return ink;
		}
	}

	paint(time: number, view: Frame, pointer: Position | undefined, selected: string | null, dragged?: ScreenNode, revealed?: string) {
		const { ctx, data: { colors, settings }, highlights, get, roads } = this;
		const delta = time - this.last > 60 ? 16 : Math.max(1, time - this.last);
		this.last = time;
		this.project(view, dragged, revealed);
		const locked = selected ? get.get(selected)?.owner : undefined;
		const hovered = pointer && this.pick(pointer);
		const point = hovered ?? (locked?.hit ? locked : undefined);
		if (point && !highlights.has(point)) highlights.set(point, 0);
		const focuses = new Map<ScreenNode, ReturnType<GraphMap["focus"]>>();
		const neighbors: Neighbors = new Map();
		let animate = false;
		// Each real pair keeps its route. Only reveal hidden endpoints while
		// highlighting, without changing who owns a condensed point.
		for (const [target, value] of highlights) {
			const step = this.reduced ? 1 : delta / (target === point ? 180 : 220);
			const next = target === point ? Math.min(1, value + step) : value - step;
			if (next <= 0 || !target.hit) { highlights.delete(target); continue; }
			highlights.set(target, next);
			if (next < 1) animate = true;
			const focus = this.map.focus(target.ids);
			focuses.set(target, focus);
			for (const pair of focus.links) {
				const from = target.ids.has(pair.from);
				const n = get.get(from ? pair.to : pair.from)!;
				if (target === point) neighbors.set(n, { link: roads.routes.get(pair)!, source: get.get(from ? pair.from : pair.to)! });
				if (!n.hit && n.split < 1 && n !== point) {
					const f = smooth(next);
					n.u += (view.u + n.x * view.z - n.u) * f;
					n.v += (view.v + n.y * view.z - n.v) * f;
					n.split += (1 - n.split) * f;
				}
			}
		}
		ctx.globalAlpha = 1;
		ctx.fillStyle = colors.background;
		ctx.fillRect(0, 0, view.w, view.h);
		this.areas.paint(ctx, view, 0.74 * (settings.regions.edgeAlpha / 0.2) ** 0.65);
		const dark = colors.clusterLightness.label > 50;
		const { lit, animate: roadsAnimating } = drawConnections(ctx, {
			view, get, roads, highlights, focusFor: n => focuses.get(n)!, pointer: point ? undefined : pointer,
			delta, reduced: this.reduced,
			dark, edge: colors.edge, width: settings.edgeWidth,
		});
		// In the close-up, the smaller concepts need less of a visual penalty.
		// Condensed points still use their mass and split to show aggregation.
		const detail = smooth(Math.log(view.zoom / 5) / Math.log(11 / 5));
		for (const n of this.nodes) {
			if (!n.split || n.u < -90 || n.v < -90 || n.u > view.w + 90 || n.v > view.h + 90) continue;
			const weight = n.data.weight, emphasis = lit.get(n) ?? 0;
			const sizeWeight = weight + (1 - weight) * 0.55 * detail;
			const r = n.radius = (1.18 + sizeWeight * 2.2 + 0.49 * Math.log2(n.mass) + Math.min(view.zoom - 1, 9) * 0.22)
				* Math.sqrt(n.split) * settings.nodeSize / 2;
			const baseOpacity = (0.62 + 0.38 * weight) * n.split;
			// Keep the fade for points still separating from their parent.
			const opacity = baseOpacity + (1 - baseOpacity) * detail * smooth((n.split - 0.25) / 0.5);
			if (dark) {
				ctx.globalAlpha = baseOpacity * 0.28;
				const halo = r * 4.8;
				ctx.drawImage(this.glow, n.u - halo, n.v - halo, 2 * halo, 2 * halo);
			}
			ctx.globalAlpha = opacity + (1 - opacity) * emphasis;
			ctx.fillStyle = "#f5f5f7";
			ctx.beginPath();
			ctx.arc(n.u, n.v, r + 1.1 * emphasis, 0, Math.PI * 2);
			ctx.fill();
			if (!dark) {
				ctx.strokeStyle = colors.node;
				ctx.lineWidth = 1;
				ctx.stroke();
			}
			if (emphasis && n !== point) {
				ctx.globalAlpha = 0.78 * emphasis;
				ctx.strokeStyle = dark ? "#92ffe7" : "#00685a";
				ctx.lineWidth = 1.3;
				ctx.beginPath();
				ctx.arc(n.u, n.v, r + 3.5, 0, 2 * Math.PI);
				ctx.stroke();
			}
		}
		const focusInk = dark ? "#82ffe1" : "#007362";
		animate = this.labels.paint(view, point, neighbors, lit, delta, locked?.hit ? locked : undefined, focusInk) || animate;
		const rings = locked?.hit && locked !== point ? new Map(highlights).set(locked, 1) : highlights;
		for (const [n, value] of rings) {
			ctx.globalAlpha = smooth(value);
			ctx.fillStyle = "#101a21";
			ctx.strokeStyle = focusInk;
			ctx.lineWidth = 2;
			ctx.beginPath();
			ctx.arc(n.u, n.v, n.radius + 6, 0, 2 * Math.PI);
			ctx.fill();
			ctx.stroke();
			ctx.fillStyle = "#effffc";
			ctx.beginPath();
			ctx.arc(n.u, n.v, n.radius + 1.5, 0, 2 * Math.PI);
			ctx.fill();
		}
		ctx.globalAlpha = 1;
		return animate || roadsAnimating;
	}
}
