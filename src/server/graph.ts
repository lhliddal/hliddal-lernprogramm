import { previewSession } from "./graph-preview.ts";
import { readSubjectCatalog } from "../agent/subjects.ts";
import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import { GRAPH_REVIEWS_FILE, LEDGER_FILES, POSITIONS_FILE } from "../../config.ts";
import type { GraphSnapshot } from "../core/contracts.ts";
import type { GraphCostSummary } from "../core/cost-summary.ts";
import { graphCostSummary } from "../core/cost-summary.ts";
import { inferredChainId, projectReviews } from "../core/graph-review.ts";
import { getGraph, graphSnapshot } from "../core/graph.ts";
import {
	deleteNodeTraces,
	type NodeDeletionStats,
} from "../core/graph-deletion.ts";
import { extractionStatuses } from "../agent/subagents/extraction.ts";
import { stores } from "./stores.ts";
import { callCost } from "./pricing.ts";

/**
 * Server-side graph entry for the home view (GET /api/graph). A PURE READ:
 * the extraction pipeline (the sole graph writer) is triggered by quiz
 * answers in sessions (turn-service), never from here — the home view
 * reflects whatever the pipeline has merged so far.
 */
export function graphView(): GraphSnapshot {
	const organization = stores.sourceOrganizationStore.read();
	const names = Object.fromEntries(Object.entries(organization.placements).flatMap(([id, p]) => p.name === undefined ? [] : [[id, p.name]]));
	const titles = new Map<string, string>();
	try {
		for (const subject of readSubjectCatalog().subjects) titles.set(subject.id, subject.title);
	} catch {
		// An unreadable subject catalogue must not hide the knowledge graph.
	}
	if (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_LH_GRAPH_PREVIEW === "1") {
		const chatStore = { getChat: (id: string) => stores.chatStore.getChat(id) ?? previewSession(id) };
		return graphSnapshot({ graphStore: stores.graphStore, chatStore }, names, titles);
	}
	return graphSnapshot(stores, names, titles);
}

/** The graph view's cost surface (GET /api/graph/costs — the 2026-09 cost
 *  pill): fold every usage channel into stage totals + recent runs. A pure
 *  read over the chat records (chat-front-door runs), the notes sources
 *  (notes-front-door runs), and the naming ledger (graph-global runs);
 *  dollars are inferred by the pure core fold (core/cost-summary.ts +
 *  prices.ts) — nothing here stores or caches money. */
export function graphCosts(): GraphCostSummary {
	const chats = stores.chatStore
		.listChats()
		.flatMap((summary) => {
			const record = stores.chatStore.getChat(summary.id);
			return record?.extractions?.length
				? [{ title: record.title ?? summary.id, extractions: record.extractions }]
				: [];
		});
	const sources = stores.graphStore
		.readSources()
		.filter((s) => s.extractions?.length)
		.map((s) => ({ filePath: s.filePath, extractions: s.extractions! }));
	return graphCostSummary({ chats, sources }, callCost);
}

// A drag changes the canvas revision without invalidating a review.
function modified(file: string) {
	return fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

export function graphContentRevision(): number {
	return Math.max(modified(LEDGER_FILES.nodes), modified(LEDGER_FILES.chains), modified(LEDGER_FILES.relations), modified(GRAPH_REVIEWS_FILE));
}

export function graphRevision(): number {
	return Math.max(graphContentRevision(), modified(LEDGER_FILES.sessions), modified(LEDGER_FILES.coverage), modified(POSITIONS_FILE));
}

// ─── single-node deletion (node interlude, owner-locked full-death) ──────────

/** What deleteGraphNode did — the route maps it straight to HTTP. */
export type NodeDeleteOutcome =
	| { ok: false; status: 404; code: "not_found"; error: string }
	| { ok: false; status: 409; code: "extraction_running" | "changed_group"; error: string }
	| { ok: true; stats: NodeDeletionStats; graphRevision: number };

/**
 * Delete one node by id — FULL DEATH (core/graph-deletion.ts for the
 * ledger semantics). The guard family is deliberately NOT the chat
 * one, and the reasoning is worth writing down:
 *
 *   - No turn/jobs gates. Turns and background jobs never write the
 *     graph ledgers; a turn's follow-up extraction registers as a run,
 *     and every code path here is synchronous — nothing can register
 *     or merge between the gate and the ledger rewrite (the event loop
 *     never yields inside this function).
 *   - THE EXTRACTION GATE — 409 while ANY pipeline run is registered,
 *     anywhere. A mid-flight run holds findings extracted from
 *     transcripts that predate the deletion; its merges could re-add
 *     aliases, provenance, or events to the dying node (the
 *     re-reference risk the dispatch flags). Unlike chat deletion we
 *     do NOT abort the run: it belongs to some session, and killing
 *     that session's spend is outside this deletion's blast radius —
 *     the UI retries once the dock drains. A run that starts AFTER
 *     the deletion is legitimate re-learning: it reads post-deletion
 *     ledgers, mints a fresh node for a re-taught topic, and
 *     mergeFindings ignores linkTo ids that no longer exist (the
 *     existingIds guard) — no dangling edges, no resurrection.
 */
export function deleteGraphNode(nodeId: string, mergedIds: string[] = []): NodeDeleteOutcome {
	if (extractionStatuses().length > 0) {
		return {
			ok: false,
			status: 409,
			code: "extraction_running",
			error: "An extraction is running — try again when it finishes",
		};
	}
	// THE SYNC BLOCK — no awaits below (the doc above): the gate and the
	// rewrite are one atomic stretch of the event loop.
	const { graphStore } = stores;
	const runs = graphStore.readReviews();
	if (nodeId.startsWith("arg_")) {
		for (const run of runs) {
			const index = run.operations.findIndex(op => op.kind === "derive" && inferredChainId(run.id, op) === nodeId);
			if (index < 0) continue;
			run.operations.splice(index, 1);
			graphStore.writeReviews(runs.filter(r => r.operations.length));
			return { ok: true, stats: { chainsRemoved: 1 }, graphRevision: graphRevision() };
		}
	} else if (runs.length || mergedIds.length) {
		// Expanding a delete to multiple raw ids requires the exact group
		// confirmed in the dialog, even if another window applied a review.
		const graph = projectReviews(getGraph(graphStore), runs);
		const current = graph.nodes.find(n => n.id === nodeId);
		const group = current?.mergedIds ?? [];
		if (group.length !== mergedIds.length || !group.every(id => mergedIds.includes(id))) {
			return { ok: false, status: 409, code: "changed_group", error: "Die Gruppe hat sich geändert. Wähle die Knoten erneut aus." };
		}
		// A split part has no ledger row of its own. Removing the source
		// proposition here would also erase all of its sibling statements.
		if (current && [nodeId, ...group].some(id => id.startsWith("part_"))) {
			graphStore.writeReviews([...runs, {
				id: randomUUID(), level: "quick", createdAt: new Date().toISOString(),
				operations: [{ kind: "hide", id: nodeId }],
			}]);
			return { ok: true, stats: { chainsRemoved: 0 }, graphRevision: graphRevision() };
		}
	}
	const stats = deleteNodeTraces(graphStore, nodeId, mergedIds);
	if (stats === null) {
		return { ok: false, status: 404, code: "not_found", error: "No such node" };
	}
	return { ok: true, stats, graphRevision: graphRevision() };
}

