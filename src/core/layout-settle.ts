import type { ChatStore, GraphStore } from "./ports.ts";
import { graphLayout } from "./graph-layout.ts";
import { isDeepStrictEqual } from "node:util";
import { attachImpToCommunities, birthSessionOf } from "./session-clusters.ts";
import { applySubjectPlacements, topicPartition } from "./graph-topics.ts";
import { deriveView, reviewedGraph } from "./graph.ts";

/** Extraction extends the saved map. Explicit regrouping recomputes it.
 * Never overwrite newer coordinates or decisions during an async layout. */
export async function settleGraphLayout(
	graphStore: Pick<GraphStore, "readNodes" | "readChains" | "readPositions" | "writePositions" | "readReviews"> & Partial<Pick<GraphStore, "readSources">>,
	chatStore?: Pick<ChatStore, "getChat">,
	regroup = false,
): Promise<void> {
	const reviews = graphStore.readReviews?.() ?? [];
	const graph = reviewedGraph(graphStore, reviews);
	if (graph.nodes.length === 0) return;
	const view = deriveView(graph);
	const before = graphStore.readPositions();
	const subjects: Record<string, string> = {};
	for (const source of graphStore.readSources?.() ?? []) {
		if (source.subject) subjects[source.id] = source.subject;
	}
	if (chatStore) for (const id of new Set(graph.nodes.map(birthSessionOf))) {
		if (!id || id.startsWith("src_")) continue;
		const subject = chatStore.getChat(id)?.hybrid?.subject;
		if (subject) subjects[id] = subject;
	}
	for (const run of reviews) applySubjectPlacements(subjects, run.operations);
	const communities = topicPartition(graph, reviews, subjects);
	attachImpToCommunities(communities, graph.nodes, graph.chains);
	const next = await graphLayout({ ...view, clusters: communities }, regroup ? undefined : new Map(Object.entries(before)));
	if (!isDeepStrictEqual(before, graphStore.readPositions()) ||
		!isDeepStrictEqual(reviews, graphStore.readReviews?.() ?? [])) return;
	graphStore.writePositions(Object.fromEntries(next));
}
