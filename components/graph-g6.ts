import {
	AutoAdaptLabel, Circle, CircleCombo, ExtensionCategory, Graph, register,
	type Label, type AutoAdaptLabelOptions, type CircleComboStyleProps, type ElementDatum, type GraphData,
	type IElementEvent, type IElementDragEvent, type RuntimeContext, type Point,
} from "@antv/g6";
import type { GraphRenderSettings, Position } from "@/src/core";
import type { CanvasData, CanvasEvents, MapCamera } from "./graph-canvas.ts";
import type { GraphMap } from "./graph-map.ts";

/** AutoAdaptLabel otherwise reorders the entire canvas once per visible
 * label on every pan. Keep G6's collision pass and stable paint layers. */
class Statement extends Circle {
	toFront() { return this; }
	// Hull remeasures on drag. A zoom-scaled label is not part of the dot.
	getRenderBounds() { return this.getShape("key")?.getRenderBounds() ?? super.getRenderBounds(); }
}
register(ExtensionCategory.NODE, "statement", Statement);

/** G6 normally measures every child including text to fit an enclosure.
 * Hull supplies the enclosure here. The combo itself is a small, fixed
 * landmark, so revealing a long label cannot move an entire ancestry. */
class Landmark extends CircleCombo {
	toFront() { return this; }
	protected getExpandedKeySize(): [number, number, number] { return [7, 7, 0]; }
	getComboPosition({ x, y }: Required<CircleComboStyleProps>): Point { return [Number(x), Number(y)]; }
}
register(ExtensionCategory.COMBO, "landmark", Landmark);

/** Apply semantic zoom to G6 shapes in place. Sending a data update per
 * wheel event would also refresh every incident edge, parent and hull. */
class MapLabels extends AutoAdaptLabel {
	constructor(context: RuntimeContext, options: AutoAdaptLabelOptions) {
		super(context, options);
		options.connect(this);
	}
	element(id: string) { return this.context.element!.getElement(id); }
	collisions() { this.onToggleVisibility({ type: "map:labels" }); }
	move({ x, y, k }: MapCamera, animate: boolean) {
		const [w, h] = this.context.graph.getSize();
		const z = this.context.graph.getZoom();
		return this.context.viewport!.transform({
			mode: "absolute", scale: k, translate: [(w / 2 - x) * z, (h / 2 - y) * z],
		}, animate ? { duration: 360, easing: "ease-out" } : false);
	}
}
register(ExtensionCategory.BEHAVIOR, "map-labels", MapLabels);

const xy = (point: Point): Position => ({ x: point[0]!, y: point[1]! });
const motion = () => !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function extent(ids: Iterable<string>, positions: Map<string, Position>) {
	let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
	for (const id of ids) {
		const p = positions.get(id);
		if (!p) continue;
		left = Math.min(left, p.x);
		right = Math.max(right, p.x);
		top = Math.min(top, p.y);
		bottom = Math.max(bottom, p.y);
	}
	return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
}

export class KnowledgeMap {
	private graph: Graph;
	private labels!: MapLabels;
	private observer: ResizeObserver;
	private map!: GraphMap;
	private positions!: Map<string, Position>;
	private settings!: GraphRenderSettings;
	private fitZoom = 1;
	private hover: string | null = null;
	private selected: string | null = null;
	private ready = false;
	private raf = 0;
	private focusTimer?: ReturnType<typeof setTimeout>;
	private priority = new Map<string, number>();

	private movement?: Promise<void>;

	constructor(private root: HTMLDivElement, private events: CanvasEvents, private initial: MapCamera | null) {
		const rank = (d: ElementDatum) => this.priority.get(d.id!) ?? 0;
		const graph = this.graph = new Graph({
			container: root, canvas: { enableMultiLayer: false }, width: root.clientWidth, height: root.clientHeight,
			animation: motion(), zoomRange: [0.002, 14],
			node: { type: "statement", animation: false }, combo: { type: "landmark", animation: false }, edge: { animation: false },
			behaviors: [
				"drag-canvas", { type: "zoom-canvas", sensitivity: 0.3 },
				{ type: "drag-element", animation: false, dropEffect: "move",
					enable: (e: IElementDragEvent) => e.targetType === "node" && !e.target.id.startsWith("arg_"),
					onFinish: (ids: string[]) => this.commitDrag(ids) },
				{ type: "map-labels", padding: [3, 5], throttle: 55,
					connect: (labels: MapLabels) => { this.labels = labels; },
					sort: (a: ElementDatum, b: ElementDatum) => Math.sign(rank(b) - rank(a)) },
			],
		});
		graph.on<IElementEvent>("node:click", ({ target }) => {
			if (target.id.startsWith("arg_")) return;
			events.onSelect(target.id, xy(graph.getViewportByCanvas(graph.getElementPosition(target.id))));
		});
		graph.on<IElementEvent>("node:contextmenu", ({ target, viewport }) =>
			events.onContext(target.id, { x: viewport.x, y: viewport.y }));
		graph.on("canvas:contextmenu", () => events.onContext(null, { x: 0, y: 0 }));
		graph.on("canvas:click", () => events.onStageClick());
		// HoverActivate counts hops. A joint argument needs its other
		// premises, but never a second unrelated step from a direct edge.
		graph.on<IElementEvent>("node:pointerenter", ({ target }) => this.preview(target.id));
		graph.on("node:pointerleave", () => this.preview(null));
		graph.on("node:dragstart", () => { this.preview(null); events.onStageClick(); });
		// FocusElement pans to the text bounds and cannot zoom in the
		// same motion. Centre and scale together, only for topic clicks.
		graph.on<IElementEvent>("combo:click", ({ target }) => {
			this.go({ ...xy(graph.getElementPosition(target.id)), k: Math.min(14, graph.getZoom() * 1.65) });
		});
		graph.on("aftertransform", () => {
			if (!this.ready) return;
			const { x, y } = xy(graph.getViewportCenter());
			const k = graph.getZoom();
			events.onCameraMove({ x, y, k });
			this.schedule();
		});
		this.observer = new ResizeObserver(() => {
			if (!this.ready || !root.clientWidth || !root.clientHeight) return;
			const [w, h] = graph.getSize();
			if (w === root.clientWidth && h === root.clientHeight) return;
			const { x, y } = xy(graph.getViewportCenter());
			const k = graph.getZoom(), fitted = Math.abs(k / this.fitZoom - 1) < 0.01;
			graph.resize(root.clientWidth, root.clientHeight);
			const fit = this.overview();
			this.go(fitted ? fit : { x, y, k }, false);
		});
		this.observer.observe(root);
	}

	private overview(): MapCamera {
		const [w, h] = this.graph.getSize();
		const { x, y, width, height } = extent(this.positions.keys(), this.positions);
		// Allow for the top tools and the floating composer below the map.
		const bottom = Math.min(162, h * 0.23), top = Math.min(84, h * 0.12);
		const k = this.fitZoom = Math.max(0.002, Math.min(1.25, w * 0.86 / (width + 96), (h - top - bottom) / (height + 96)));
		return { x, y: y + (bottom - top) / (2 * k), k };
	}

	private go(camera: MapCamera, animate = motion()) {
		const move = this.movement = this.labels.move(camera, animate);
		void move.then(() => {
			if (this.movement === move) this.movement = undefined;
			this.schedule();
		});
		this.schedule();
	}

	fit() { if (this.ready) this.go(this.overview()); }

	private preview(id: string | null) {
		clearTimeout(this.focusTimer);
		this.focusTimer = setTimeout(() => {
			this.hover = id;
			this.schedule();
		}, id ? 45 : 70);
	}

	select(id: string | null) {
		this.selected = id;
		this.schedule();
	}

	private commitDrag(ids: string[]) {
		for (const id of ids) {
			this.positions.set(id, xy(this.graph.getElementPosition(id)));
		}
		this.events.onCommit(Object.fromEntries(this.positions));
		this.schedule();
	}

	async render(map: GraphMap, positions: Map<string, Position>, data: CanvasData, settings: GraphRenderSettings, rearrange: boolean) {
		const { graph } = this;
		const first = !graph.rendered;
		this.ready = false;
		this.map = map;
		this.positions = positions;
		this.settings = settings;
		const fit = this.overview();
		const { colors, fontFamily } = data;
		const { regions } = settings;
		const shade = (hue: number, light: number) => `hsl(${hue}, 48%, ${light}%)`;
		const text = {
			label: false, labelFontFamily: fontFamily, labelBackground: false,
			labelStroke: colors.background, labelLineJoin: "round" as const, labelWordWrap: true, labelMaxLines: 2,
		};
		// Keep each label on the same side as the camera moves. Prefer
		// the space opposite the connected lines, including junctions.
		const direction = new Map<string, Position>();
		for (const { source, target, data } of map.edges) {
			if (!data.edge) continue;
			const a = positions.get(source)!, b = positions.get(target)!;
			const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
			for (const id of [source, target]) {
				const sum = direction.get(id) ?? { x: 0, y: 0 };
				const sign = id === source ? 1 : -1;
				sum.x += sign * (a.x - b.x) / d;
				sum.y += sign * (a.y - b.y) / d;
				direction.set(id, sum);
			}
		}
		const align = (id: string) => {
			const { x, y } = direction.get(id) ?? { x: 0, y: 0 };
			if (Math.abs(x) > 1.65 * Math.abs(y)) return { labelPlacement: x < 0 ? "left" : "right", labelOffsetX: x < 0 ? -4 : 4 } as const;
			return { labelPlacement: y < 0 ? "top" : "bottom", labelOffsetY: y < 0 ? -4 : 4 } as const;
		};
		const scene: GraphData = {
			nodes: map.nodes.map(({ id, combo, data }) => ({ id, combo, data, style: {
				...positions.get(id), ...text, ...align(id), zIndex: 2, labelText: data.label, labelFill: colors.hoverText, labelPointerEvents: "none",
				// A zero-size G6 shape has an empty box anchored at the world origin.
				size: data.junction ? 0.01 : settings.nodeSize * (3.4 + data.weight * 6),
				fill: data.hue == null ? colors.node : shade(data.hue, colors.clusterLightness.label),
				stroke: colors.background, lineWidth: data.junction ? 0 : 0.8, opacity: data.junction ? 0 : 0.6,
				cursor: "pointer", pointerEvents: data.junction ? "none" : "auto", increasedLineWidthForHitTesting: 5,
			} })),
			combos: map.combos.map(({ id, combo, data }) => {
				const { x, y } = extent(data.members, positions);
				const ink = shade(data.hue, colors.clusterLightness.label);
				return { id, combo, data, style: {
					x, y, ...text, zIndex: 3, labelText: data.label, labelFill: ink, labelFontWeight: 600,
					labelPlacement: "center", labelPointerEvents: "auto", cursor: "pointer",
					fill: ink, fillOpacity: 0, strokeOpacity: 0, lineWidth: 0, padding: 0,
				} };
			}),
			edges: map.edges.map(({ id, source, target, data }) => ({ id, source, target, data, style: {
				zIndex: 1, stroke: colors.edge, lineWidth: settings.edgeWidth, opacity: 0, visibility: "hidden", pointerEvents: "none",
				lineDash: data.relation ? [1.5, 3.5] : data.inferred ? [5, 3] : [],
				endArrow: !!data.edge && !target.startsWith("arg_") && !data.relation,
				endArrowSize: settings.arrowLength * 2.2, endArrowType: "triangle", endArrowLineWidth: 0,
			} })),
		};
		graph.setPlugins(regions.enabled ? map.combos.filter(c => c.data.kind === "leaf" || !map.combos.some(d => d.combo === c.id)).map(c => ({
			key: "area:" + c.id, type: "hull", members: c.data.members, padding: regions.dilation,
			fill: shade(c.data.hue, colors.clusterLightness.ring), fillOpacity: regions.edgeAlpha * 0.47,
			stroke: shade(c.data.hue, colors.clusterLightness.ring), strokeOpacity: regions.edgeAlpha * 0.65,
			shadowBlur: regions.blur * 0.5, shadowColor: shade(c.data.hue, colors.clusterLightness.ring),
			pointerEvents: "none", zIndex: -1,
		})) : []);
		graph.setData(scene);
		await graph.render();
		if (graph.destroyed) return;
		this.ready = true;
		if (first || rearrange) this.go(first && this.initial ? this.initial : fit, !first && motion());

		this.paint();
	}

	private schedule() {
		if (!this.ready || this.raf) return;
		this.raf = requestAnimationFrame(() => {
			this.raf = 0;
			if (!this.ready) return;
			this.paint();
			if (this.movement) this.schedule();
		});
	}

	private paint() {
		const { graph, map, labels, settings } = this;
		const zoom = graph.getZoom();
		const focus = this.selected ?? this.hover;
		const frame = map.frame(zoom / this.fitZoom, focus, settings.labelZoom);
		const { x: cx, y: cy } = xy(graph.getViewportCenter());
		const [w, h] = graph.getSize();

		this.priority.clear();
		const showText = (id: string, alpha: number, font: number, rank: number, heading: boolean) => {
			const el = labels.element(id)!;
			const label = el.getShape("label");
			const { x, y } = xy(graph.getElementPosition(id));
			if (alpha < 0.06 || Math.abs(x - cx) * zoom > w / 2 + 120 || Math.abs(y - cy) * zoom > h / 2 + 30) {
				if (label) el.update({ label: false });
				return;
			}
			this.priority.set(id, rank);
			if (!label) el.update({
				label: true, labelFontSize: font, labelLineWidth: 3, labelMaxWidth: heading ? 220 : 175,
				labelLineHeight: font * 1.22,
			});
			// Scale only the labels present this frame. FixElementSize also
			// rebuilds incident paths and misses labels created mid-transition.
			const shape = el.getShape<Label>("label");
			shape.setLocalScale(1 / zoom);
			const ink = shape.getShape("text");
			if (ink.attributes.opacity !== alpha) ink.style.opacity = alpha;
		};
		for (const { id, data } of map.nodes) {
			if (data.junction) continue;
			const { opacity, label } = frame.nodes.get(id)!;
			const active = frame.members.has(id);
			const el = labels.element(id)!;
			const key = el.getShape("key");
			const r = settings.nodeSize * (1.7 + 3 * data.weight);
			const radius = Math.max(r, (active ? 3.5 : 1 + data.weight) / zoom);
			if (label || el.getShape("label")) showText(id, label, settings.labelSize * 4.3,
				(id === focus ? 10 : active ? 5 : 0) + data.weight, false);
			if (key.attributes.r !== radius) key.style.r = radius;
			if (key.attributes.opacity !== opacity) key.style.opacity = opacity;
		}
		for (const { id, data } of map.combos) {
			const { label, opacity } = frame.combos.get(id)!;
			const font = settings.clusterLabelSize * (data.kind === "subject" ? 1.45 : data.kind === "parent" ? 1.1 : 1);
			showText(id, settings.clusterLabels ? label : 0, font, label * (1 + 2 * opacity) + 0.01 * data.depth, true);
		}
		for (const { id, data } of map.edges) {
			const key = labels.element(id)!.getShape("key");
			const alpha = frame.edges.get(id)!;
			const rest = data.edge ? (data.crossTopic ? 0.11 : 0.52) : (data.depth === 0 ? 0.48 : 0.115);
			const opacity = alpha * (focus ? 0.98 : rest);
			if (key.attributes.opacity !== opacity) {
				key.style.opacity = opacity;
				key.style.visibility = opacity ? "visible" : "hidden";
				// G clones the marker template for each rendered path.
				const arrow = key.parsedStyle.markerEnd;
				if (arrow) { arrow.style.opacity = opacity; arrow.style.visibility = key.style.visibility; }
			}
			if (!opacity) continue;
			const px = focus ? 1.6 : data.edge ? 1 : 0.8 + Math.log2(data.count + 1) * 0.36;
			const width = settings.edgeWidth * px / zoom;
			if (key.attributes.lineWidth !== width) key.style.lineWidth = width;
		}
		labels.collisions();
	}

	destroy() {
		this.ready = false;
		this.observer.disconnect();
		clearTimeout(this.focusTimer);
		cancelAnimationFrame(this.raf);
		this.graph.destroy();
	}
}
