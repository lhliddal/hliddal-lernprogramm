import type { GraphReader } from "./graph-ledgers.ts";
import type { ChatStore, GraphStore } from "./ports.ts";
import { graphLayout } from "./graph-layout.ts";
import { isDeepStrictEqual } from "node:util";
import { birthSessionOf } from "./session-clusters.ts";
import { graphSubjects, topicPartition } from "./graph-topics.ts";
import { deriveView, layoutKey, reviewedGraph } from "./graph.ts";

type LayoutStore = GraphReader & Pick<GraphStore, "readPositions" | "writePositions" | "readReviews"> & Partial<Pick<GraphStore, "readSources">>;

export function layoutInputs(
	graphStore: LayoutStore,
	chatStore?: Pick<ChatStore, "getChat">,
) {
	const reviews = graphStore.readReviews?.() ?? [];
	const graph = reviewedGraph(graphStore, reviews);
	const view = deriveView(graph);
	const subjects = graphSubjects(graph.nodes.map(birthSessionOf), reviews, graphStore, chatStore);
	const communities = topicPartition(graph, reviews, subjects);
	return { reviews, input: { ...view, clusters: communities } };
}

/** One solve per changed batch. Never feed previous positions into the simulation. */
export async function settleGraphLayout(
	graphStore: LayoutStore,
	chatStore?: Pick<ChatStore, "getChat">,
): Promise<void> {
	const { input, reviews } = layoutInputs(graphStore, chatStore);
	if (!input.nodes.length) return;
	const key = layoutKey(input);
	const cached = graphStore.readPositions(key);
	if (input.nodes.every(n => cached[n.id])) return;
	const before = graphStore.readPositions();
	const next = await graphLayout(input);
	if (!isDeepStrictEqual(before, graphStore.readPositions()) ||
		!isDeepStrictEqual(reviews, graphStore.readReviews?.() ?? [])) return;
	graphStore.writePositions(Object.fromEntries(next), key);
}
