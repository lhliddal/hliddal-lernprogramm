import { smooth, graphBounds, graphLayout, mapScale, MAP_ZOOM, type GraphRenderSettings, type GraphSnapshot, type Position } from "@/src/core";
import { GraphScene, type ScreenNode } from "./graph-scene.ts";

export const CLUSTER_LIGHTNESS = {
	dark: { region: 51, label: 78 },
	light: { region: 42, label: 30 },
};

export interface CanvasData {
	snapshot: GraphSnapshot;
	visible: ReadonlySet<string> | null;
	settings: GraphRenderSettings;
	colors: {
		background: string;
		node: string;
		edge: string;
		hoverText: string;
		clusterLightness: { region: number; label: number };
	};
	fontFamily: string;
}

export type MapCamera = Position & { k: number };
export interface CanvasEvents {
	onSelect(id: string, anchorX: number, regionInk?: string): void;
	onStageClick(): void;
	onLevel?(level: number): void;
	onContext(id: string | null, anchor: Position): void;
	onCameraMove(camera: MapCamera): void;
	onCommit(positions: Record<string, Position>): void;
	onError(error: unknown): void;
}

type Drag = { start: Position; origin: Position; point?: ScreenNode; moved: boolean };

/** The camera is in persistent world coordinates. Changes to filters and
 * the viewport never feed their projection back into the layout. */
export class GraphCanvasRenderer {
	private canvas?: HTMLCanvasElement;
	private ctx!: CanvasRenderingContext2D;
	private observer?: ResizeObserver;
	private scene?: GraphScene;
	private data?: CanvasData;
	private positions = new Map<string, Position>();
	private selected: string | null = null;
	private inspectorLeft?: number;
	private revealed: string | undefined;
	private pointer?: Position;
	private drag?: Drag;
	private camera?: MapCamera;
	private transition?: { from: MapCamera; to: MapCamera; start: number };
	private unfiltered?: MapCamera;
	private fitZoom = 1;
	private w = 0;
	private h = 0;
	private raf = 0;
	private level = -1;
	private generation = 0;

	constructor(private root: HTMLDivElement, private events: CanvasEvents, private initial: MapCamera | null) {}

	async setData(data: CanvasData, review = false, rearrange = false) {
		const generation = ++this.generation;
		try {
			const snapshotChanged = this.data?.snapshot !== data.snapshot;
			const filtering = data.visible !== null;
			const prior = this.data?.visible;
			const filterChanged = data.visible !== prior && (!prior || !data.visible ||
				prior.size !== data.visible.size || [...data.visible].some(id => !prior.has(id)));
			const first = !this.data;
			if (snapshotChanged || rearrange) {
				const saved = new Map(Object.entries(data.snapshot.positions ?? {}));
				const next = await graphLayout(data.snapshot, rearrange ? undefined : saved);
				if (generation !== this.generation) return;
				const moved = review && [...next].some(([id, p]) => {
					const prior = this.positions.get(id);
					return prior && (prior.x !== p.x || prior.y !== p.y);
				});
				this.positions = next;
				if (rearrange) this.events.onCommit(Object.fromEntries(next));
				if (moved || rearrange) this.camera = this.unfiltered = undefined;
			}
			if (!this.canvas) this.mount();
			this.drag = undefined;
			this.data = data;
			this.scene = new GraphScene(this.ctx, data, this.positions);
			const overview = this.overview();
			if (filtering) {
				this.unfiltered ??= this.camera ?? this.initial ?? overview;
				if (filterChanged || !this.camera) this.camera = this.fitTo(this.scene.nodes);
			} else {
				this.camera = this.unfiltered ?? this.camera ?? this.initial ?? overview;
				this.unfiltered = undefined;
			}
			if (filterChanged || snapshotChanged) this.transition = undefined;
			this.initial = null;
			if (rearrange || review && snapshotChanged) this.events.onCameraMove(this.unfiltered ?? this.camera);
			else if (!first && filterChanged) this.events.onStageClick();
			this.schedule();
		} catch (error) {
			if (generation === this.generation) this.events.onError(error);
		}
	}

	setSelected(id: string | null) {
		if (id !== this.revealed) this.revealed = undefined;
		if (!id) this.inspectorLeft = undefined;
		this.selected = id;
		this.schedule();
	}

	selectNode(id: string) {
		let node = this.scene?.get.get(id);
		if (node?.data.inline) node = node.parent;
		if (!node || !this.camera) return;
		this.pointer = undefined;
		this.move({ x: node.x, y: node.y, k: Math.max(this.camera.k, this.fitZoom * (node.data.detail ? MAP_ZOOM.details : MAP_ZOOM.focus)) });
		this.revealed = id;
		this.setSelected(id);
		return { anchorX: this.w / 2, regionInk: this.scene?.regionInk(id) };
	}

	placeInspector(left: number, anchorX: number) {
		this.inspectorLeft = left;
		const overflow = anchorX - left + 24;
		if (this.camera && overflow > 0) this.camera = { ...this.camera, x: this.camera.x + overflow / this.camera.k };
		this.schedule();
	}

	rearrange() {
		if (this.data) void this.setData(this.data, false, true);
	}

	// Leave room for the app's header and floating composer.
	private get centerY() {
		return (this.h + Math.min(84, this.h * 0.12) - Math.min(162, this.h * 0.23)) / 2;
	}

	private fitTo(points: Iterable<Position>): MapCamera {
		const { x, y, width, height } = graphBounds(points);
		const available = this.h - Math.min(84, this.h * 0.12) - Math.min(162, this.h * 0.23);
		const k = Math.max(0.002, Math.min(1.25, this.w * 0.9 / (width + 96), available / (height + 96)));
		return { x, y, k };
	}

	private overview() {
		const bounds = this.data!.snapshot.nodes.flatMap(({ id }) => id.startsWith("arg_") ? [] : [this.positions.get(id)!]);
		const overview = this.fitTo(bounds);
		this.fitZoom = overview.k;
		return overview;
	}

	fit() {
		if (this.scene?.nodes.length) this.move(this.fitTo(this.scene.nodes));
	}

	zoomTo(level: number) {
		if (!this.camera || !this.scene) return;
		if (level === 0) {
			const { x, y } = graphBounds(this.scene.nodes);
			this.move({ x, y, k: this.fitZoom });
			return;
		}
		const target = this.selected ? this.scene.get.get(this.selected) : undefined;
		const { x, y } = target ?? this.camera;
		const k = this.fitZoom * (level === 1 ? MAP_ZOOM.topics : level === 2 ? MAP_ZOOM.statements : MAP_ZOOM.details);
		this.move({ x, y, k }, level === 3 || this.camera.k > this.fitZoom * MAP_ZOOM.statements);
	}

	private move(camera: MapCamera, animate = false) {
		if (animate && this.camera && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
			this.transition = { from: this.camera, to: camera, start: performance.now() };
		} else {
			this.transition = undefined;
			this.camera = camera;
		}
		this.selected = null;
		this.inspectorLeft = undefined;
		this.revealed = undefined;
		this.events.onCameraMove(this.unfiltered ?? camera);
		this.schedule();
	}

	private schedule() {
		if (this.raf || !this.scene) return;
		this.raf = requestAnimationFrame(time => {
			this.raf = 0;
			if (!this.scene || !this.camera || !this.w || !this.h) return;
			if (this.transition) {
				const { from, to, start } = this.transition;
				const t = smooth((time - start) / 420);
				this.camera = {
					x: from.x + t * (to.x - from.x),
					y: from.y + t * (to.y - from.y),
					k: from.k * (to.k / from.k) ** t,
				};
				if (t === 1) this.transition = undefined;
			}
			const { x, y, k } = this.camera;
			const scale = mapScale(k / this.fitZoom, this.data!.settings);
			if (scale.level !== this.level) this.events.onLevel?.(this.level = scale.level);
			try {
				const more = this.scene.paint(time, {
					u: this.w / 2 - x * k, v: this.centerY - y * k, z: k, scale, w: this.w, h: this.h,
					inspectorLeft: this.inspectorLeft,
				}, this.drag ? undefined : this.pointer, this.selected, this.drag?.moved ? this.drag.point : undefined, this.revealed);
				if (more || this.transition) this.schedule();
			} catch (error) { this.events.onError(error); }
		});
	}

	private resize() {
		const { clientWidth: w, clientHeight: h } = this.root;
		const scale = window.devicePixelRatio || 1;
		const canvas = this.canvas!;
		if (!w || !h || (w === this.w && h === this.h && canvas.width === Math.round(w * scale))) return;
		const previous = this.scene && this.fitTo(this.scene.nodes);
		this.w = w;
		this.h = h;
		canvas.width = Math.round(w * scale);
		canvas.height = Math.round(h * scale);
		this.ctx.setTransform(scale, 0, 0, scale, 0, 0);
		if (!this.scene) return;
		const fitted = !this.camera || previous && Math.abs(this.camera.k / previous.k - 1) < 0.01 &&
			Math.hypot(this.camera.x - previous.x, this.camera.y - previous.y) * previous.k < 1;
		const overview = this.overview();
		if (fitted) this.camera = this.data?.visible ? this.fitTo(this.scene.nodes) : overview;
		this.events.onStageClick();
		this.schedule();
	}

	private mount() {
		const canvas = this.canvas = document.createElement("canvas");
		canvas.className = "block size-full touch-none";
		canvas.setAttribute("aria-label", "Wissenskarte");
		this.root.append(canvas);
		this.ctx = canvas.getContext("2d", { alpha: false })!;
		this.resize();
		this.observer = new ResizeObserver(() => this.resize());
		this.observer.observe(this.root);
		const local = (event: MouseEvent) => {
			const rect = canvas.getBoundingClientRect();
			return { x: event.clientX - rect.left, y: event.clientY - rect.top };
		};
		canvas.onpointerdown = e => {
			if (e.button !== 0 || !this.camera || !this.scene) return;
			this.transition = undefined;
			const start = local(e), point = this.scene.pick(start);
			const { x, y } = point ?? this.camera;
			this.drag = { start, point, origin: { x, y }, moved: false };
			canvas.setPointerCapture(e.pointerId);
		};
		canvas.onpointermove = e => {
			const p = this.pointer = local(e);
			const { drag, camera } = this;
			if (drag && camera) {
				const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
				if (!drag.moved && Math.hypot(dx, dy) < 4) return;
				if (!drag.moved && drag.point) this.events.onStageClick();
				drag.moved = true;
				if (drag.point) {
					drag.point.x = drag.origin.x + dx / camera.k;
					drag.point.y = drag.origin.y + dy / camera.k;
				} else {
					this.move({ x: drag.origin.x - dx / camera.k, y: drag.origin.y - dy / camera.k, k: camera.k });
				}
			}
			this.schedule();
		};
		canvas.onpointerup = e => {
			const { drag, camera, data, scene } = this;
			if (!drag || !camera || !data || !scene) return;
			this.drag = this.pointer = undefined;
			const { point, moved } = drag;
			if (point && moved) {
				const p = { x: point.x, y: point.y };
				this.positions.set(point.id, p);
				this.events.onCommit({ [point.id]: p });
				this.scene = new GraphScene(this.ctx, data, this.positions);
			} else if (point && point.id !== this.selected) {
				this.events.onSelect(point.id, point.u, scene.regionInk(point.id));
			} else if (!moved) {
				const heading = scene.labels.headingAt(local(e));
				if (heading && !point) {
					const k = Math.min(this.fitZoom * MAP_ZOOM.max, camera.k * 1.65);
					this.move({ x: camera.x + (heading.x - this.w / 2) / camera.k, y: camera.y + (heading.y - this.centerY) / camera.k, k });
				} else this.events.onStageClick();
			}
			this.schedule();
		};
		canvas.onpointercancel = () => {
			if (this.drag?.point) Object.assign(this.drag.point, this.drag.origin);
			this.drag = this.pointer = undefined;
			this.schedule();
		};
		canvas.onpointerleave = () => { this.pointer = undefined; this.schedule(); };
		canvas.oncontextmenu = e => {
			e.preventDefault();
			const p = local(e);
			this.events.onContext(this.scene?.pick(p)?.id ?? null, p);
		};
		canvas.addEventListener("wheel", e => {
			e.preventDefault();
			if (!this.camera || this.drag) return;
			const { x, y, k } = this.camera, p = this.pointer = local(e);
			const next = Math.max(this.fitZoom * MAP_ZOOM.min, Math.min(this.fitZoom * MAP_ZOOM.max, k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.002))));
			this.move({ x: x + (p.x - this.w / 2) * (1 / k - 1 / next), y: y + (p.y - this.centerY) * (1 / k - 1 / next), k: next });
		}, { passive: false });
		window.addEventListener("keydown", this.escape);
	}

	private escape = (e: KeyboardEvent) => {
		if (e.key !== "Escape" || e.defaultPrevented) return;
		this.pointer = undefined;
		if (this.selected) this.events.onStageClick();
		this.schedule();
	};

	destroy() {
		this.generation++;
		this.observer?.disconnect();
		if (this.raf) cancelAnimationFrame(this.raf);
		if (this.canvas) {
			window.removeEventListener("keydown", this.escape);
			this.canvas.remove();
		}
		this.scene = undefined;
	}
}
