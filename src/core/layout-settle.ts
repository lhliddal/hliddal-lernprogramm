import type { ChatStore, GraphStore } from "./ports.ts";
import { graphLayout, reviewedLayout, type LayoutInput } from "./graph-layout.ts";
import { isDeepStrictEqual } from "node:util";
import { birthSessionOf } from "./session-clusters.ts";
import { applySubjectPlacements, topicPartition } from "./graph-topics.ts";
import { deriveView, reviewedGraph } from "./graph.ts";

type LayoutStore = Pick<GraphStore, "readNodes" | "readChains" | "readPositions" | "writePositions" | "readReviews"> & Partial<Pick<GraphStore, "readSources">>;

export function layoutInputs(
	graphStore: LayoutStore,
	chatStore?: Pick<ChatStore, "getChat">,
) {
	const reviews = graphStore.readReviews?.() ?? [];
	const graph = reviewedGraph(graphStore, reviews);
	const view = deriveView(graph);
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
	return { reviews, input: { ...view, clusters: communities } };
}

/** Growth extends the saved map. Reviews compare the whole batch against the
 * previous geometry. Explicit regrouping always releases the old coordinates. */
export async function settleGraphLayout(
	graphStore: LayoutStore,
	chatStore?: Pick<ChatStore, "getChat">,
	regroup: boolean | LayoutInput = false,
): Promise<void> {
	const { input, reviews } = layoutInputs(graphStore, chatStore);
	if (!input.nodes.length) return;
	const before = graphStore.readPositions();
	const saved = new Map(Object.entries(before));
	const next = typeof regroup === "boolean"
		? await graphLayout(input, regroup ? undefined : saved, saved)
		: await reviewedLayout(regroup, input, saved);
	if (typeof regroup !== "boolean" && isDeepStrictEqual(next, saved)) return;
	if (!isDeepStrictEqual(before, graphStore.readPositions()) ||
		!isDeepStrictEqual(reviews, graphStore.readReviews?.() ?? [])) return;
	graphStore.writePositions(Object.fromEntries(next));
}
