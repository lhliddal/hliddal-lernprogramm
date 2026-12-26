import type { Cluster, GraphEdge } from "@/src/core";

export type Pt = { x: number; y: number };

function headingIds({ id, subjectId, subjectTitle, parent }: Cluster) {
	const subject = subjectId ?? subjectTitle;
	return {
		leaf: id,
		subject: "subject:" + subject,
		parent: JSON.stringify([subject, parent?.normalize().toLowerCase()]),
	};
}

/** A multi-premise argument counts as one hop through its junction.
 * Only the active node expands its neighbourhood, never its cluster peers. */
export function graphFocus(id: string, clusters: Cluster[], edges: GraphEdge[], visible: ReadonlySet<string> | null) {
	const focus = new Set<string>();
	const shown = (key: string) => !visible || visible.has(key);
	if (!shown(id)) return null;
	focus.add(id);
	const cluster = clusters.find(c => c.members.includes(id));
	for (const member of cluster?.members ?? []) if (!member.startsWith("arg_") && shown(member)) focus.add(member);

	const junctions = new Set<string>();
	for (const { from, to } of edges) {
		const neighbour = from === id ? to : to === id ? from : null;
		if (!neighbour || !shown(neighbour)) continue;
		focus.add(neighbour);
		if (neighbour.startsWith("arg_")) junctions.add(neighbour);
	}
	if (junctions.size) for (const { from, to } of edges) {
		if (junctions.has(from) && shown(to)) focus.add(to);
		if (junctions.has(to) && shown(from)) focus.add(from);
	}
	return { members: focus, headings: cluster && headingIds(cluster) };
}

/** One undirected overview line per topic pair. A joint argument is
 * bundled as a whole, always from premises to the actual conclusion.
 * Leave incomplete and unclassified arguments in the ordinary layer. */
export function topicBridges(
	clusters: Cluster[], edges: GraphEdge[], visible: ReadonlySet<string> | null,
) {
	const topic = new Map<string, string>();
	for (const c of clusters) if (c.topic) {
		for (const id of c.members) if (!visible || visible.has(id)) topic.set(id, c.id);
	}
	const pairs = new Map<string, { from: string; to: string; count: number }>();
	const bundled = new Set<GraphEdge>();
	const joints = new Map<string, GraphEdge[]>();
	function collect(inputs: GraphEdge[], output: GraphEdge) {
		const target = topic.get(output.to);
		if (!target || inputs.some(e => !topic.has(e.from))) return;
		const sources = new Set(inputs.map(e => topic.get(e.from)!));
		sources.delete(target);
		if (!sources.size) return;
		bundled.add(output);
		for (const e of inputs) bundled.add(e);
		for (const source of sources) {
			const [from, to] = source < target ? [source, target] : [target, source];
			const key = from + "\0" + to;
			const pair = pairs.get(key) ?? { from, to, count: 0 };
			pair.count++;
			pairs.set(key, pair);
		}
	}
	if (topic.size) {
		for (const e of edges) {
			if (!e.to.startsWith("arg_")) continue;
			const inputs = joints.get(e.to) ?? [];
			inputs.push(e);
			joints.set(e.to, inputs);
		}
		for (const e of edges) {
			if (e.to.startsWith("arg_") || (visible && !visible.has(e.from))) continue;
			collect(joints.get(e.from) ?? [e], e);
		}
	}
	return { pairs: [...pairs.values()], bundled };
}

/** Stable hue per cluster id. A final rotation separates consecutive ids. */
export function clusterHue(id: string): number {
	let h = 0;
	for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
	return h * 137 % 360;
}

export type Heading = {
	id: string;
	label: string | null;
	subjectTitle?: string;
	cx: number;
	cy: number;
	hue: number;
	count: number;
	level: "subject" | "parent" | "leaf";
	parent?: string;
	hasTopics?: boolean;
	lines: string[] | null;
	width?: number;
};

/** Overview and parent headings use the same visible propositions as the
 * leaves. Junctions never bias a centroid or add to the topic's weight. */
export function graphHeadings(clusters: Cluster[], nodes: ReadonlyMap<string, Pt>, visible: ReadonlySet<string> | null) {
	const groups = new Map<string, Heading>();
	const leaves: Heading[] = [];
	for (const cluster of clusters) {
		let count = 0, x = 0, y = 0;
		for (const id of cluster.members) {
			if (id.startsWith("arg_") || (visible && !visible.has(id))) continue;
			const node = nodes.get(id);
			if (!node) continue;
			count++;
			x += node.x;
			y += node.y;
		}
		if (!count) continue;
		const { id, label, parent, subjectId, subjectTitle } = cluster;
		const subject = subjectId ?? subjectTitle;
		const hue = clusterHue(subject ?? id);
		function add(key: string, level: "subject" | "parent", title: string) {
			let group = groups.get(key);
			if (!group) {
				group = { id: key, label: title, level, count: 0, cx: 0, cy: 0, hue, lines: null };
				groups.set(key, group);
			}
			group.cx += x;
			group.cy += y;
			group.count += count;
			if (label) group.hasTopics = true;
		}
		const keys = headingIds(cluster);
		if (subjectTitle) add(keys.subject, "subject", subjectTitle);
		if (parent) add(keys.parent, "parent", parent);
		if (label) leaves.push({
			id, label, subjectTitle, level: "leaf", parent,
			count, cx: x / count, cy: y / count, hue, lines: null,
		});
	}
	const grouped = [...groups.values()];
	for (const g of grouped) {
		g.cx /= g.count;
		g.cy /= g.count;
	}
	return [...grouped, ...leaves].sort((a, b) => b.count - a.count);
}

export type LabelBox = { x: number; y: number; w: number; h: number };

export function overlapsLabel(a: LabelBox, b: LabelBox) {
	return Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h;
}

/** Prefer the normal baseline. A hover preview can use the space above
 * its node instead, without displacing any persistent label. */
export function preferAbove(below: LabelBox, above: LabelBox, titles: LabelBox[], height: number) {
	const clashes = (box: LabelBox) => titles.some(p => overlapsLabel(p, box));
	return above.y >= above.h / 2 && (below.y + below.h / 2 > height || (clashes(below) && !clashes(above)));
}

/** A small vertical nudge preserves the anchor's x coordinate. Lower
 * priority headings wait until more space opens up on zoom. */
export function placeLabel(placed: LabelBox[], box: LabelBox, width: number, height: number, nudge = false): LabelBox | undefined {
	if (box.x < 0 || box.x > width || box.y < 0 || box.y > height) return;
	const half = box.w / 2;
	const x = nudge ? Math.max(half, Math.min(box.x, width - half)) : box.x;
	const top = box.h / 2, bottom = height - top;
	const y = nudge ? Math.max(top, Math.min(box.y, bottom)) : box.y;
	// Only headings may move. Cap displacement so a heading stays near
	// its own topic, even when the viewport is very crowded.
	for (const offset of nudge ? [0, 20, -20, 40, -40, 60, -60] : [0]) {
		const candidate = y + offset;
		if (nudge && (candidate < top || candidate > bottom)) continue;
		const result = { x, y: candidate, w: box.w, h: box.h };
		if (placed.some(p => overlapsLabel(p, result))) continue;
		placed.push(result);
		return result;
	}
}
