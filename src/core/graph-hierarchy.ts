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
		labelDepth?: 0 | 1;
		hue: number;
		members: string[];
	};
};

/** Preserve the full path for grouping and routing. Only the subject and
 * outermost topic carry a heading. Sources supply subject membership. */
export function graphHierarchy(clusters: readonly Cluster[], visible: ReadonlySet<string> | null = null) {
	const byId = new Map<string, GraphCombo>();
	const membership = new Map<string, GraphCombo[][]>();
	for (const cluster of clusters) {
		const members = cluster.members.filter(id => !id.startsWith("arg_") && (!visible || visible.has(id)));
		if (!members.length) continue;
		const subject = cluster.subjectId ?? cluster.subjectTitle;
		const parents = topicParents(cluster.parent);
		const hue = clusterHue(subject ?? parents[0]?.normalize().toLowerCase() ?? cluster.id);
		const path: GraphCombo[] = [];
		function add(id: string, label: string, kind: GraphCombo["data"]["kind"]) {
			let group = byId.get(id);
			if (!group) {
				const labelDepth = kind === "subject" ? 0 : path.length === (subject ? 1 : 0) ? 1 : undefined;
				group = { id, combo: path.at(-1)?.id, data: { label, kind, depth: path.length, labelDepth, hue, members: [] } };
				byId.set(id, group);
			}
			for (const member of members) group.data.members.push(member);
			path.push(group);
		}
		if (subject) add("subject:" + subject, cluster.subjectTitle ?? subject, "subject");
		if (cluster.topic && cluster.label) {
			const prefix = [subject];
			for (const name of parents) {
				prefix.push(name.normalize().toLowerCase());
				add(JSON.stringify(prefix), name, "parent");
			}
			add(cluster.id, cluster.label, "leaf");
		}
		if (!path.length) continue;
		path.reverse();
		for (const member of members) {
			if (!membership.has(member)) membership.set(member, []);
			membership.get(member)!.push(path);
		}
	}
	for (const paths of membership.values()) paths.sort((a, b) => a[0]!.id.localeCompare(b[0]!.id));
	return { combos: [...byId.values()], membership };
}
