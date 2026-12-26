import { graphLayout, type GraphRenderSettings, type GraphSnapshot, type Position } from "@/src/core";
import { graphMap } from "./graph-map.ts";
import type { KnowledgeMap } from "./graph-g6.ts";

export const CLUSTER_LIGHTNESS = {
	dark: { ring: 60, label: 78 },
	light: { ring: 42, label: 30 },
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
		clusterLightness: { ring: number; label: number };
	};
	fontFamily: string;
}

export type MapCamera = Position & { k: number };
export interface CanvasEvents {
	onSelect(id: string, anchor: Position): void;
	onStageClick(): void;
	onContext(id: string | null, anchor: Position): void;
	onCameraMove(camera: MapCamera): void;
	onCommit(positions: Record<string, Position>): void;
	onError(error: unknown): void;
}

/** Keep G6 out of server rendering and of the empty home screen. A slow
 * first layout must never overwrite a later snapshot, filter or drag. */
export class GraphCanvasRenderer {
	private engine?: KnowledgeMap;
	private data?: CanvasData;
	private selection: string | null = null;
	private pending = false;
	private busy = false;
	private regroup = false;
	private recenter = false;
	private positions = new Map<string, Position>();
	private snapshot?: GraphSnapshot;

	constructor(private root: HTMLDivElement, private events: CanvasEvents, private initial: MapCamera | null) {}

	setData(data: CanvasData, review = false) {
		this.data = data;
		this.recenter ||= review;
		void this.draw();
	}

	setSelected(id: string | null) {
		this.selection = id;
		this.engine?.select(id);
	}

	fit() { this.engine?.fit(); }

	rearrange() {
		this.regroup = true;
		void this.draw();
	}

	private async draw() {
		this.pending = true;
		if (this.busy) return;
		this.busy = true;
		try {
			const { KnowledgeMap } = await import("./graph-g6.ts");
			while (this.pending && this.data) {
				this.pending = false;
				const data = this.data;
				const { snapshot, settings, visible } = data;
				if (this.regroup || this.snapshot !== snapshot) {
					const previous = this.regroup ? undefined : new Map(Object.entries(snapshot.positions ?? {}));
					const positions = await graphLayout(snapshot, previous);
					if (this.pending || !this.data) continue;
					if (this.recenter && this.snapshot !== snapshot) {
						this.recenter = [...positions].some(([id, point]) => {
							const prior = this.positions.get(id);
							return prior && (prior.x !== point.x || prior.y !== point.y);
						});
					}
					this.snapshot = snapshot;
					this.positions = positions;
					if (this.regroup) this.events.onCommit(Object.fromEntries(positions));
				}
				const fit = this.regroup || this.recenter;
				this.regroup = this.recenter = false;
				this.engine ??= new KnowledgeMap(this.root, this.events, this.initial);
				await this.engine.render(graphMap(snapshot, visible), this.positions, data, settings, fit);
				if (this.data) this.engine.select(this.selection);
			}
		} catch (error) {
			if (this.data) this.events.onError(error);
		} finally {
			this.busy = false;
			if (!this.data) this.engine?.destroy();
		}
	}

	destroy() {
		this.data = undefined;
		if (!this.busy) this.engine?.destroy();
	}
}
