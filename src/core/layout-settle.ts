import type { ChatStore, GraphStore } from "./ports.ts";
import { incrementalLayout } from "./layout.ts";
import { attachImpToCommunities, birthSessionOf } from "./session-clusters.ts";
import { applySubjectPlacements, topicPartition } from "./graph-topics.ts";
import { deriveView, reviewedGraph } from "./graph.ts";

/**
 * The merge-time settle: recompute the resting layout from the CURRENT
 * graph + the positions ledger, and replace the ledger. Called by the
 * extraction pipeline, confirmed graph changes and the
 * positions-commit endpoint when the graph grew under a live-physics
 * commit (client positions become the anchor set). Synchronous — it must
 * finish before the next /api/graph fetch reflects the change.
 *
 * CHAINS-PRIMARY (owner, 2026-09-30): the settle lays out the DERIVED
 * view — propositions AND the derived implication nodes (one per chain,
 * arg_ ids) over the derived untyped arrows — so positions exist for
 * every node the canvas renders. Implication nodes participate in the
 * physics as regular nodes (rendering specialization comes later).
 *
 * SPLIT FROM layout.ts deliberately (2026-09-13): layout.ts is in the
 * browser barrel, and the settle needs the cluster partition for the
 * cluster centroid pull — this module must not ship in the client bundle.
 * Server code imports it DIRECTLY; it is never re-exported through
 * src/core/index.ts.
 */
export function settleGraphLayout(
	graphStore: Pick<GraphStore, "readNodes" | "readChains" | "readPositions" | "writePositions" | "readReviews"> & Partial<Pick<GraphStore, "readSources">>,
	chatStore?: Pick<ChatStore, "getChat">,
	regroup = false,
): void {
	const reviews = graphStore.readReviews?.() ?? [];
	const graph = reviewedGraph(graphStore, reviews);
	if (graph.nodes.length === 0) return;
	const view = deriveView(graph);
	const previous = new Map(Object.entries(graphStore.readPositions()));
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
	const next = incrementalLayout(view.nodes, view.edges, previous, {
		// Still seed from saved positions, but let an explicit regroup move them.
		anchorRetention: regroup ? 1 : undefined,
		clusters: communities,
		logicalEdges: view.logicalEdges,
		impLinks: view.impLinks,
	});
	graphStore.writePositions(Object.fromEntries(next));
}
