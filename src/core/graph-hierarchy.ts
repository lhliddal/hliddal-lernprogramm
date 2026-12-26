import type { Cluster } from "./contracts/graph.ts";
import { topicParents } from "./graph-review-types.ts";

/** Stable hue per subject, independent of filters or new siblings. */
export function clusterHue(id: string): number {
	let h = 0;
	for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
	return h * 137 % 360;
}

export type GraphCombo = {
	id: string;
	combo?: string;
	data: {
		label: string;
		kind: "subject" | "parent" | "leaf";
		depth: number;
		hue: number;
		members: string[];
	};
};

/** One hierarchy for layout and display. Source files supply subject
 * membership only. A shorter branch keeps its last endpoint as other
 * branches unfold. Geometry-only implication junctions never add members. */
export function graphHierarchy(clusters: readonly Cluster[], visible: ReadonlySet<string> | null = null) {
	const entries = clusters.map(cluster => ({
		cluster,
		subject: cluster.subjectId ?? cluster.subjectTitle,
		members: cluster.members.filter(id => !id.startsWith("arg_") && (!visible || visible.has(id))),
	})).filter(entry => entry.members.length);
	const split = new Set(entries.filter(e => e.cluster.topic && e.cluster.label).map(e => e.subject));
	const byId = new Map<string, GraphCombo>();
	const membership = new Map<string, string>();
	const layers: Map<string, string>[] = [];
	for (const { cluster, subject, members } of entries) {
		const parents = topicParents(cluster.parent);
		const hue = clusterHue(subject ?? parents[0]?.normalize().toLowerCase() ?? cluster.id);
		const path: string[] = [];
		function add(id: string, label: string, kind: GraphCombo["data"]["kind"]) {
			let group = byId.get(id);
			if (!group) {
				group = { id, combo: path.at(-1), data: { label, kind, depth: path.length, hue, members: [] } };
				byId.set(id, group);
			}
			for (const member of members) group.data.members.push(member);
			path.push(id);
		}
		if (subject) add("subject:" + subject, cluster.subjectTitle ?? subject, "subject");
		if (cluster.topic && cluster.label) {
			const prefix = [subject];
			for (const name of parents) {
				prefix.push(name.normalize().toLowerCase());
				add(JSON.stringify(prefix), name, "parent");
			}
			add(cluster.id, cluster.label, "leaf");
		} else if (subject && split.has(subject)) {
			add("pending:" + subject, "Ohne Thema", "leaf");
		}
		const leaf = path.at(-1);
		if (!leaf) continue;
		for (const member of members) membership.set(member, leaf);
		while (layers.length < path.length) layers.push(new Map());
	}
	for (const [member, group] of membership) {
		let id = group;
		for (let depth = layers.length - 1; depth >= 0; depth--) {
			layers[depth]!.set(member, id);
			const current = byId.get(id)!;
			if (depth === current.data.depth && current.combo) id = current.combo;
		}
	}
	return { combos: [...byId.values()], membership, layers };
}
