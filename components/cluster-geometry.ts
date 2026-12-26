import { topicParents, type Cluster } from "@/src/core";

export type Pt = { x: number; y: number };

/** Stable hue per cluster id. A final rotation separates consecutive ids. */
export function clusterHue(id: string): number {
	let h = 0;
	for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
	return h * 137 % 360;
}

export type Heading = {
	id: string;
	label: string;
	subjectTitle?: string;
	parent?: string;
	kind: "subject" | "parent" | "leaf";
	hue: number;
	members: string[];
	x: number;
	y: number;
	lines: string[];
	width?: number;
};

/** A source contributes its subject, never a topic of its own. Each layer
 * maps real statements to the heading that represents them at that zoom.
 * Shallow branches remain visible while deeper branches unfold. */
export function graphHierarchy(clusters: Cluster[], visible: ReadonlySet<string> | null) {
	const entries = clusters.map(cluster => ({
		cluster,
		members: cluster.members.filter(id => !id.startsWith("arg_") && (!visible || visible.has(id))),
	})).filter(entry => entry.members.length);
	const subjectOf = (c: Cluster) => c.subjectId ?? c.subjectTitle;
	const split = new Set(entries.filter(e => e.cluster.topic).map(e => subjectOf(e.cluster)));
	const headings = new Map<string, Heading>();
	const layers: Map<string, string>[] = [];
	const hues = new Map<string, number>();
	const routes = entries.map(({ cluster, members }) => {
		const subject = subjectOf(cluster);
		const title = cluster.subjectTitle ?? subject;
		const hue = clusterHue(subject ?? cluster.id);
		const path: Heading[] = [];
		function add(id: string, label: string, kind: Heading["kind"], parent?: string) {
			let heading = headings.get(id);
			if (!heading) {
				heading = { id, label, kind, parent, hue, members: [], x: 0, y: 0, lines: [],
					subjectTitle: kind === "leaf" ? title : undefined };
				headings.set(id, heading);
			}
			for (const member of members) heading.members.push(member);
			path.push(heading);
		}
		if (subject && title) add("subject:" + subject, title, "subject");
		if (cluster.topic && cluster.label) {
			const parents = topicParents(cluster.parent);
			const prefix = [subject];
			for (const name of parents) {
				prefix.push(name.normalize().toLowerCase());
				add(JSON.stringify(prefix), name, "parent");
			}
			add(cluster.id, cluster.label, "leaf", parents.at(-1));
		} else if (subject && split.has(subject)) {
			// A subject with both classified and pending statements needs
			// one remaining endpoint once its topics separate.
			add("pending:" + subject, "Ohne Thema", "leaf");
		}
		if (path.length) for (const id of members) hues.set(id, hue);
		return { path, members };
	});

	const depth = routes.reduce((max, r) => Math.max(max, r.path.length), 0);
	for (let i = 0; i < depth; i++) {
		const groups = new Map<string, string>();
		for (const { path, members } of routes) {
			const heading = path[i] ?? path.at(-1);
			if (heading) for (const member of members) groups.set(member, heading.id);
		}
		layers.push(groups);
	}
	// A single visible subject already supplies the context.
	const all = [...headings.values()].sort((a, b) => b.members.length - a.members.length);
	if (layers.length > 1 && routes.every(r => r.path[0] === routes[0]!.path[0]) && routes[0]?.path[0]?.kind === "subject") {
		layers.shift();
		for (const h of all) h.subjectTitle = undefined;
	}
	return { headings: all, layers, hues };
}

export type LabelBox = { x: number; y: number; w: number; h: number };

export function overlapsLabel(a: LabelBox, b: LabelBox) {
	return Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h;
}

/** Prefer the normal baseline. A hover preview can use the space above
 * its node instead, without displacing any persistent label. */
export function preferAbove(below: LabelBox, above: LabelBox, titles: LabelBox[], height: number, linksBelow = false) {
	const clashes = (box: LabelBox) => titles.some(p => overlapsLabel(p, box));
	return above.y >= above.h / 2 && (below.y + below.h / 2 > height || ((linksBelow || clashes(below)) && !clashes(above)));
}

/** Fade crowded headings at their own anchors instead of moving a title
 * whenever another label enters the viewport. */
export function titleSpace(placed: (LabelBox & { opacity?: number })[], box: LabelBox) {
	let space = 1;
	for (const p of placed) {
		const gapX = Math.abs(p.x - box.x) - (p.w + box.w) / 2;
		const gapY = Math.abs(p.y - box.y) - (p.h + box.h) / 2;
		space = Math.min(space, Math.max(0, gapX, gapY) / 8 + 1 - (p.opacity ?? 1));
		if (space <= 0) return 0;
	}
	return space;
}
