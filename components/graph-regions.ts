import { DEFAULT_REGION_TUNING, graphBounds, graphCenter, type GraphMap, type Position, type RegionTuning } from "@/src/core";
import type { CanvasData } from "./graph-canvas.ts";
import type { Frame } from "./graph-scene.ts";

// Retain the map's established subject colours. New subjects use their own
// stable hue. Each family offers a narrow range for neighbouring main topics.
const palette: Record<number, [number, number]> = {
	117: [165, 34], 50: [333, 35], 270: [265, 33], 235: [209, 23], 344: [36, 24], 306: [128, 24],
};

function mix(colors: string[]) {
	return colors.reduce((combined, color, i) => `color-mix(in srgb, ${combined}, ${color} ${100 / (i + 1)}%)`);
}

type Shade = Position & { hue: number; fill: string };

export function regions(
	map: GraphMap, points: ReadonlyMap<string, Position>, colors: CanvasData["colors"], settings: RegionTuning,
) {
	const inks = new Map<string, string>();
	const shades = new Map<string, Shade>();
	const families = new Map<string | undefined, Shade[]>();
	const headings = map.combos.filter(c => c.data.labelDepth !== undefined).sort((a, b) =>
		a.data.depth - b.data.depth || b.data.members.length - a.data.members.length);
	for (const { id, combo, data } of headings) {
		const [base, span] = palette[data.hue] ?? [data.hue, 30];
		const siblings = families.get(combo) ?? [];
		const { x, y } = graphCenter(data.members, points)!;
		let hue = base, light = colors.clusterLightness.region;
		if (data.labelDepth === 1) {
			// Prefer a contrasting hue when two main topics are close.
			let best = -1;
			for (const delta of [0, -1, 1, -0.5, 0.5]) {
				const candidate = base + delta * span;
				let score = Infinity;
				for (const other of siblings) {
					const distance = Math.hypot(x - other.x, y - other.y);
					score = Math.min(score, (0.25 + Math.abs(candidate - other.hue) / span) * (30 + distance));
				}
				if (score > best) {
					best = score;
					hue = candidate;
					light = colors.clusterLightness.region + delta * 8 * (base === 265 ? -1 : 1);
				}
			}
		}
		const shade = { x, y, hue, fill: `hsl(${hue} 92% ${light}%)` };
		shades.set(id, shade);
		if (data.labelDepth === 1) {
			siblings.push(shade);
			families.set(combo, siblings);
		}
		const label = colors.clusterLightness.label - (data.labelDepth === 0 ? 5 : 0);
		inks.set(id, `hsl(${hue} 90% ${label}%)`);
	}

	// Both textures inherit the same main topic. Subtopics have no separate tint.
	const tints = new Map<string, Shade[]>();
	const bounds = graphBounds(points.values());
	for (const n of map.nodes) {
		const headings = n.paths.flatMap(path => path.find(c => shades.has(c.id)) ?? []);
		if (!headings.length) continue;
		inks.set(n.id, mix(headings.map(c => inks.get(c.id)!)));
		if (settings.enabled) tints.set(n.id, headings.map(c => shades.get(c.id)!));
	}

	// Blur once in a bounded world-space texture. Camera and hover changes
	// only composite it. The two scales fade together as detail becomes legible.
	function texture(radius: number, softness: number) {
		if (!tints.size) return;
		const step = Math.max(9, bounds.width / 860, bounds.height / 860);
		radius *= settings.dilation / DEFAULT_REGION_TUNING.dilation;
		const r = Math.max(1, Math.round(softness * settings.blur / DEFAULT_REGION_TUNING.blur / step));
		const sigma = Math.sqrt(r * (r + 1));
		const margin = radius + 4 * sigma * step;
		const x = bounds.x - bounds.width / 2 - margin, y = bounds.y - bounds.height / 2 - margin;
		const mask = document.createElement("canvas");
		mask.width = Math.ceil((bounds.width + 2 * margin) / step);
		mask.height = Math.ceil((bounds.height + 2 * margin) / step);
		const pen = mask.getContext("2d")!;
		pen.setTransform(1 / step, 0, 0, 1 / step, -x / step, -y / step);
		pen.lineWidth = 2 * radius;
		pen.lineCap = "round";
		for (const { from, to } of map.edges) {
			const shared = tints.get(from)?.filter(s => tints.get(to)?.includes(s));
			if (!shared?.length) continue;
			const a = points.get(from)!, b = points.get(to)!;
			pen.strokeStyle = mix(shared.map(s => s.fill));
			pen.beginPath();
			pen.moveTo(a.x, a.y);
			pen.lineTo(b.x, b.y);
			pen.stroke();
		}
		for (const [id, shade] of tints) {
			const p = points.get(id)!;
			pen.fillStyle = mix(shade.map(s => s.fill));
			pen.beginPath();
			pen.arc(p.x, p.y, radius, 0, 2 * Math.PI);
			pen.fill();
		}
		const image = document.createElement("canvas");
		image.width = mask.width;
		image.height = mask.height;
		const ctx = image.getContext("2d")!;
		ctx.filter = `blur(${sigma}px)`;
		ctx.drawImage(mask, 0, 0);
		return { image, x, y, width: image.width * step, height: image.height * step };
	}

	const broad = texture(52, 51), detail = texture(37.5, 22);
	function paint(ctx: CanvasRenderingContext2D, view: Frame) {
		if (!broad || !detail) return;
		const { broadRegion, detailRegion } = view.scale;
		ctx.save();
		ctx.translate(view.u, view.v);
		ctx.scale(view.z, view.z);
		ctx.globalAlpha = broadRegion;
		ctx.drawImage(broad.image, broad.x, broad.y, broad.width, broad.height);
		if (detailRegion) {
			ctx.globalAlpha = detailRegion;
			ctx.drawImage(detail.image, detail.x, detail.y, detail.width, detail.height);
		}
		ctx.restore();
	}
	return { inks, centers: shades, paint };
}
