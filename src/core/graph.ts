/**
 * One deterministic merger for teaching sessions and notes. It resolves
 * local ids once, keeps source assertions separate from comparisons and
 * checkpoints only after all writes. The canvas and review agent share the
 * same projection of that evidence plus reversible review decisions.
 */

import { layoutGeometry, type LayoutInput } from "./graph-layout.ts";
import { createHash, randomBytes } from "node:crypto";
import type { CoverageEntry } from "./contracts/graph.ts";
import type {
	AuditVerdicts,
	ExtractedChain,
	RelationAssertion,
	SessionFindings,
	Cluster,
	EmissionStats,
	GraphEdge,
	GraphNode,
	ProvenancePoint,
	GraphSnapshot,
} from "./contracts.ts";
import { canonicalRelation, chainKey, getGraph, relationKey, simplifyChains, type DerivedGraph, type GraphReader } from "./graph-ledgers.ts";
export { getGraph, simplifyChains, type DerivedGraph } from "./graph-ledgers.ts";
import { projectReviews, validSuggestions } from "./graph-review.ts";
import { connectionDecisions } from "./review-structure.ts";
import { applySubjectPlacements, topicPartition, topicPath } from "./graph-topics.ts";
import { MIN_CLUSTER_SIZE } from "./clusters.ts";
import { formatChainLine } from "./chains.ts";
import { attachImpToCommunities, birthSessionOf, birthSessionPartition } from "./session-clusters.ts";
import { sourceFileLabel } from "./source-label.ts";
import type { ChatStore, GraphStore } from "./ports.ts";

/** The storage ports every graph operation needs, passed explicitly. */
export interface GraphDeps {
	chatStore: ChatStore;
	graphStore: GraphStore;
}

/** "n_" + 12 hex chars (contracts.ts GraphNode.id — store-assigned). */
function newGraphNodeId(): string {
	return `n_${randomBytes(6).toString("hex")}`;
}

/** "arg_" + 12 hex chars — the implication-node namespace (a chain's id
 *  IS its derived node's id; collision-free with n_ by construction). */
function newGraphChainId(): string {
	return `arg_${randomBytes(6).toString("hex")}`;
}

/** Chat batches mark individual messages as covered. Notes batches
 * checkpoint the part number under the source id and import timestamp. */
export interface MergeSource {
	onNotesMerged?: (resolved: ReadonlyMap<string, string>) => void;
	notesPart?: number;
	foldedAt: string;
	/** The batch being merged (chat path): one entry per message in the
	 *  extracted batch — undefined (notes path / coverage-less callers) →
	 *  the legacy whole-chat checkpoint is written instead. */
	coverage?: CoverageEntry[];
}

/** The run's provenance point. Chat-level by default (submit-schema slim,
 *  2026-09-28 — the run's source key is the whole point); since the anchor
 *  restore (owner, 2026-10-13) a SESSION birth may carry its passage's
 *  message id — the extractor-copied messageId, validated at the submit
 *  seam against the current batch. Chains, notes imports, and
 *  legacy/core callers lacking an anchor keep "" (chat-level). */
function pointOf(chatId: string, messageId?: string): ProvenancePoint[] {
	return [{ chatId, messageId: messageId ?? "" }];
}

// ─── the merger (extraction pipeline stage 3 — deterministic) ────────────────

/**
 * Merge one job's audited findings into the graph ledgers — the pipeline's
 * apply stage. Deterministic. Each chunk/batch job merges INDEPENDENTLY
 * (owner, 2026-09-29): resolution is a job-local in-memory map from this
 * submit's proposition ids to graph node ids — nothing persists between
 * jobs, so no job can see (or collide with) another's ids. Cross-job
 * identity is the auditor's alone: it links this job's propositions to
 * existing nodes before this function is ever called.
 *
 * Identity inside the job is the auditor's link-or-create verdict: `linkTo`
 * an existing node (validated against the ledger — an unknown id falls
 * back to create) appends a LINK line (the job's phrasings join the node's
 * aliases and the provenance unions; getGraph merges lines by id);
 * absent → a new node.
 *
 * `chatId` is the job's source key: a real chat, or a notes source id
 * ("src_…") for the format-agnostic import path. The `source` parameter
 * carries the checkpoint stamp; the merger itself is chat-store-free.
 */
export function mergeFindings(
	chatId: string,
	findings: SessionFindings,
	verdicts: AuditVerdicts,
	deps: GraphDeps,
	source: MergeSource,
): EmissionStats {
	const { graphStore: ledgers } = deps;
	const stats: EmissionStats = { nodes: 0, chains: 0 };

	// 1. Resolution: THIS job's propositions → graph node ids, built
	//    in-memory as the propositions resolve (owner, 2026-09-29: the
	//    mappings ledger is gone — a persisted table was a shared namespace
	//    across independent jobs, and cross-job id collisions silently
	//    dropped propositions and welded wrong edges). Dedupe across runs
	//    is the coverage ledger (nothing re-extracts) and the auditor's
	//    equivalence links (re-encountered knowledge merges in).
	const nodes = ledgers.readNodes();
	const reviews = ledgers.readReviews?.() ?? [];
	const chains = ledgers.readChains();
	const relations = ledgers.readRelations();
	const graph = projectReviews(getGraph({
		readNodes: () => nodes, readChains: () => chains, readRelations: () => relations,
	}), reviews);
	const decisions = connectionDecisions(reviews, graph.nodes);
	const owner = decisions.resolve;
	const existingIds = new Set(nodes.map(n => n.id));
	const mapping = new Map<string, string>();
	const now = new Date().toISOString();
	const linkOf = new Map(verdicts.links.map((l) => [l.id, l.linkTo]));

	for (const p of findings.propositions) {
		if (mapping.has(p.id)) continue;
		const linkTo = linkOf.get(p.id);
		const id = linkTo && existingIds.has(linkTo) ? linkTo : newGraphNodeId();
		const parts = id !== linkTo && typeof p.topic === "string" ? p.topic.split("›") : [];
		const initialTopic = topicPath(parts.pop(), parts.length ? parts.join("›") : undefined);
		const line = {
			...(initialTopic && { initialTopic }),
			id, name: p.name, statement: p.statement, aliases: [...p.aliases],
			createdAt: now, provenance: pointOf(chatId, p.messageId),
		};
		ledgers.appendNode(line);
		if (id !== linkTo) {
			graph.nodes.push(line);
			stats.nodes++;
		}
		mapping.set(p.id, id);
	}

	// Keep raw ids for evidence. Use the reviewed identities for conflict
	// checks only. A later connection must not undo an approved split or
	// attach a new meaning to a single fragment of a combined statement.
	const visible = new Set(graph.nodes.map(n => n.id));
	for (const run of reviews) for (const op of run.operations) {
		if (op.kind === "merge" && op.combine && owner(op.from) !== op.from) visible.delete(owner(op.into));
	}
	function resolve(endpoint: string) {
		const id = mapping.get(endpoint) ?? (existingIds.has(endpoint) ? endpoint : undefined);
		if (id && visible.has(owner(id))) return id;
	}

	const assertedByChat = new Set<string>();
	const idOfKey = new Map<string, string>();
	for (const line of chains) {
		const key = chainKey(line.premises, line.conclusion);
		if (!idOfKey.has(key)) idOfKey.set(key, line.id);
		if (line.provenance.some((pt) => pt.chatId === chatId)) assertedByChat.add(key);
	}
	const emitChain = (chain: ExtractedChain): void => {
		const conclusion = resolve(chain.conclusion);
		if (!conclusion || !chain.premises.length) return;
		const premises: string[] = [];
		for (const endpoint of chain.premises) {
			const id = resolve(endpoint);
			// Losing even one condition, or making the argument circular
			// after identity resolution, invalidates the whole argument.
			if (!id || owner(id) === owner(conclusion)) return;
			if (!premises.includes(id)) premises.push(id);
		}
		const key = chainKey(premises, conclusion);
		if (assertedByChat.has(key) || decisions.removed.has(decisions.key({ premises, conclusion }))) return;
		const id = idOfKey.get(key) ?? newGraphChainId();
		ledgers.appendChain({ id, premises, conclusion, createdAt: now, provenance: pointOf(chatId) });
		idOfKey.set(key, id);
		assertedByChat.add(key);
		stats.chains!++;
	};
	for (const chain of findings.chains) emitChain(chain);

	// Reuse the review's direction, identity and decision guards. Repeated
	// independent evidence may support an already visible link. It never
	// gives a candidate node the importing source's provenance.
	const pending: RelationAssertion[] = [];
	for (const [proposals, inferred] of [[findings.relations, false], [verdicts.relations, true]] as const) {
		for (const item of proposals ?? []) {
			const a = resolve(item.from), b = resolve(item.to);
			if (!a || !b || owner(a) === owner(b) || !item.reason.trim()) continue;
			if (inferred && mapping.has(item.from) === mapping.has(item.to)) continue;
			const [from, relation, to] = canonicalRelation({ from: a, to: b, relation: item.relation });
			if (decisions.removed.has(decisions.key({ from, relation, to }))) continue;
			pending.push({ from, relation, to, reason: item.reason.trim(), sourceId: chatId, ...(inferred && { inferred: true }) });
		}
	}
	if (pending.length) {
		const proposals = pending.map(r => ({
			kind: "link" as const, from: owner(r.from), to: owner(r.to), relation: r.relation, reason: r.reason,
		}));
		const allowed = new Set((graph.relations ?? []).map(relationKey));
		for (const op of validSuggestions(graph, proposals)) if (op.kind === "link") allowed.add(relationKey(op));
		// A later explicit assertion may strengthen an inferred comparison.
		const recorded = new Map(relations.filter(r => r.sourceId === chatId).map(r => [relationKey(r), r]));
		for (const row of pending) {
			const key = relationKey(row);
			const prior = recorded.get(key);
			if (prior && (!prior.inferred || row.inferred)) continue;
			if (!allowed.has(decisions.key(row))) continue;
			ledgers.appendRelation(row);
			recorded.set(key, row);
			stats.relations = (stats.relations ?? 0) + 1;
		}
	}

	// 2b. Simplification over the whole ledger, inside the serialized audit
	//     section. Only drop a key if the ranked alternative works with the
	//     premises and chains still available. Dropped keys take every
	//     provenance line with them (the rewrite is atomic); chain counts
	//     above count appends only.
	const allChains = ledgers.readChains();
	const keptChains = simplifyChains(allChains);
	if (keptChains.length !== allChains.length) {
		ledgers.rewriteLedgers({ chains: keptChains });
		stats.droppedChains = allChains.length - keptChains.length;
	}

	// 3. Checkpoint — THE COVERAGE DISCIPLINE (vision-extraction-coverage.md):
	//    only now, after every append succeeded, is the batch covered. The
	//    chat path appends one CoverageEntry per message (per-batch atomic —
	//    an abort or failure mid-run leaves earlier batches covered, this
	//    batch's messages uncovered); notes imports record each merged part.
	if (source.coverage !== undefined) {
		for (const entry of source.coverage) ledgers.appendCoverage(entry);
	} else {
		ledgers.appendCheckpoint({ chatId, foldedAt: source.foldedAt, ...(source.notesPart && { notesPart: source.notesPart }) });
		source.onNotesMerged?.(mapping);
	}
	return stats;
}

/** Overlay accepted decisions for the map. Raw evidence stays independent. */
export function reviewedGraph(
	store: GraphReader & Pick<GraphStore, "readReviews">,
	reviews = store.readReviews?.() ?? [],
): DerivedGraph {
	return projectReviews(getGraph(store), reviews);
}

/** The DERIVED view — what the canvas renders. A SINGLE-premise chain
 *  collapses to ONE direct arrow premise → conclusion (no imp node:
 *  a chain is always N-in/1-out, so one premise is the degenerate
 *  1-in-1-out case). A MULTI-premise chain mints an implication NODE
 *  (id = the chain's arg_ id; name "⟹"; statement = the chain line;
 *  the chain's provenance/createdAt) plus arrows: each premise → the
 *  implication node, the implication node → the conclusion — the
 *  canvas renders imp nodes as pure geometry (owner, rendering arc:
 *  invisible, unpickable; co-premise lines converge headless to a
 *  point, one arrowed line leaves it). Dangling chains
 *  (a member node missing) drop here — the deletion cascades should
 *  prevent them; this is the honest belt. */
export function deriveView(graph: DerivedGraph): {
	nodes: GraphNode[];
	edges: GraphEdge[];
	logicalEdges: GraphEdge[];
	impLinks: Array<{ id: string; premises: string[]; conclusion: string }>;
} {
	const names: Record<string, { name: string }> = {};
	for (const node of graph.nodes) names[node.id] = { name: node.name };
	const live = new Set(graph.nodes.map((node) => node.id));
	const impNodes: GraphNode[] = [];
	const edges: GraphEdge[] = [...(graph.relations ?? [])];
	// The LOGICAL edge set (owner, 2026-09-30): every chain contracted to
	// direct premise→conclusion arrows over PROPOSITION ids only —
	// what inference semantics (the depth pass) consumes. The drawn edges
	// are the canvas image; these are the meaning.
	const impLinks: Array<{ id: string; premises: string[]; conclusion: string }> = [];
	const logicalEdges: GraphEdge[] = [];
	const logicalSeen = new Set<string>();
	const emitLogical = (from: string, to: string): void => {
		const key = from + "\u0000" + to;
		if (logicalSeen.has(key)) return;
		logicalSeen.add(key);
		logicalEdges.push({ from, to });
	};
	for (const chain of graph.chains) {
		if (!live.has(chain.conclusion) || !chain.premises.every((premise) => live.has(premise))) continue;
		for (const premise of chain.premises) emitLogical(premise, chain.conclusion);
		const origin = chain.inferred ? { inferred: true as const } : {};
		// Single premise: the argument IS a plain arrow — no geometry
		// point needed (the 1-in/1-out collapse; rendering arc, owner).
		if (chain.premises.length === 1) {
			edges.push({ from: chain.premises[0]!, to: chain.conclusion, ...origin });
			continue;
		}
		impNodes.push({
			id: chain.id,
			name: "⟹",
			statement: formatChainLine(chain, names),
			aliases: [],
			createdAt: chain.createdAt,
			provenance: [...chain.provenance],
		});
		// The junction's linkage — what the depth pass needs for the
		// midpoint anchor (owner, 2026-09-30).
		impLinks.push({ id: chain.id, premises: [...chain.premises], conclusion: chain.conclusion });
		for (const premise of chain.premises) edges.push({ from: premise, to: chain.id, ...origin });
		edges.push({ from: chain.id, to: chain.conclusion, ...origin });
	}
	return { nodes: [...graph.nodes, ...impNodes], edges, logicalEdges, impLinks };
}

// ─── the /api/graph payload ──────────────────────────────────────────────────

/** Pick short, distinct examples of recurring concepts without inventing a topic. */
function regionTopics(names: string[]): string | null {
	const counts = new Map<string, number>();
	const candidates = names.filter(name => name.trim()).map(name => {
		const words = new Set(name.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu));
		for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
		return { name, words };
	});
	// Average recurrence per word. Below 12 characters brevity no longer earns a bonus.
	const ranked = candidates.map(({ name, words }) => ({
		name, words,
		score: [...words].reduce((sum, word) => sum + counts.get(word)! - 1, 0) / Math.max(1, words.size) / Math.max(12, name.length),
	})).sort((a, b) => b.score - a.score || a.name.length - b.name.length);
	const first = ranked[0];
	if (!first) return null;
	const second = ranked.find(other => other.name !== first.name && other.score > 0 &&
		![...other.words].some(word => first.words.has(word)));
	return second ? first.name + " · " + second.name : first.name;
}

export function layoutKey(input: LayoutInput) {
	return createHash("sha256").update(JSON.stringify(layoutGeometry(input))).digest("hex");
}

/** Everything the home graph view needs, in one fetch (shape: contracts). */
export function graphSnapshot(deps: {
	graphStore: GraphStore;
	chatStore: { getChat(id: string): { title: string; titlePending?: boolean; hybrid?: { subject?: string } } | null };
}, sourceNames: Readonly<Record<string, string>> = {}, subjectTitles?: ReadonlyMap<string, string>): GraphSnapshot {
	const reviews = deps.graphStore.readReviews?.() ?? [];
	const graph = reviewedGraph(deps.graphStore, reviews);
	const headings = new Map<string, string>();
	for (const run of reviews) for (const op of run.operations) {
		if (op.kind === "title") headings.set(op.id, op.name);
	}
	// Keep the full argument (including its origin) alongside the geometry.
	const view = deriveView(graph);
	const nodes = view.nodes;

	const nodeChats = new Map<string, Set<string>>();
	const touch = (nodeId: string, chatId: string): void => {
		let chats = nodeChats.get(nodeId);
		if (!chats) {
			chats = new Set();
			nodeChats.set(nodeId, chats);
		}
		chats.add(chatId);
	};
	for (const node of nodes) {
		for (const pt of node.provenance) touch(node.id, pt.chatId);
	}
	// Labels for every source the graph can point back at: real chats
	// (title, deep-linkable) and imported notes files (path, static — the
	// format-agnostic front door's provenance).
	const sourceIds = new Set<string>();
	for (const chats of nodeChats.values()) {
		for (const id of chats) sourceIds.add(id);
	}
	const sessions: Record<string, string> = {};
	const needsTopic = new Set<string>();
	const sourceSubjects: Record<string, string> = {};
	const fileSources: Record<string, string> = {};
	// One read of the sources map per snapshot: readSources() re-reads and
	// re-parses sources.json on every call.
	const sources = new Map(deps.graphStore.readSources().map(s => [s.id, s]));
	for (const id of sourceIds) {
		const chat = deps.chatStore.getChat(id);
		if (chat) {
			sessions[id] = chat.title;
			if (chat.titlePending || /(?:^| · )(?:Neue Sitzung|Neue Übungssitzung|Untitled session)$|…$/i.test(chat.title.trim())) {
				needsTopic.add(id);
			}
			if (chat.hybrid?.subject) sourceSubjects[id] = chat.hybrid.subject;
			continue;
		}
		const source = sources.get(id);
		if (source) {
			fileSources[id] = source.filePath;
			if (source.subject) sourceSubjects[id] = source.subject;
		}
	}

	const nodeSessions: Record<string, string[]> = {};
	for (const [nodeId, chats] of nodeChats) {
		const ids = [...chats].filter((id) => sessions[id] !== undefined || fileSources[id] !== undefined);
		if (ids.length > 0) nodeSessions[nodeId] = ids;
	}

	// Keep even small approved topics and subject members in the overview.
	// Only source-only hulls need the native minimum proposition count.
	for (const run of reviews) applySubjectPlacements(sourceSubjects, run.operations);
	const communities = topicPartition(graph, reviews, sourceSubjects);
	const nodeNames = new Map(needsTopic.size ? graph.nodes.map(node => [node.id, node.name] as const) : []);
	const clusters: Cluster[] = communities
		.filter(c => c.topic || c.subjectId || c.members.length >= MIN_CLUSTER_SIZE)
		.map((community) => {
			// Display names never replace the original provenance path.
			const tinySource = !community.topic && community.members.length < MIN_CLUSTER_SIZE;
			const heading = headings.get(community.id);
			const file = fileSources[community.id];
			const subject = community.subjectId;
			return {
				...community,
				...(subject ? { subjectTitle: subjectTitles?.get(subject) ?? subject } : {}),
				...(heading ? { reviewedTitle: true as const } : {}),
				label: tinySource ? null : heading ?? community.label ?? (needsTopic.has(community.id)
					? regionTopics(community.members.map(id => nodeNames.get(id) ?? ""))
					: sessions[community.id] ?? (file === undefined ? null : sourceNames[community.id] ?? sourceFileLabel(file))),
			};
		});
	// Junctions follow the premises after the hull filter, never inflating
	// the proposition count that determines whether a source is visible.
	attachImpToCommunities(clusters, graph.nodes, graph.chains);

	// The client can place missing points using the same layout as the server.
	const positions = deps.graphStore.readPositions(layoutKey({ ...view, clusters: communities }));

	return {
		nodes,
		propositions: graph.nodes,
		edges: view.edges,
		logicalEdges: view.logicalEdges,
		impLinks: view.impLinks,
		chains: graph.chains,
		sessions,
		fileSources,
		nodeSessions,
		sourceSubjects,
		clusters,
		...(Object.keys(positions).length > 0 ? { positions } : {}),
	};
}

// ─── Prober graph tools — the data seam (wave 7, owner-locked 2026-09-23) ───

/** One session in the prober's graph view: every provenance anchor the
 *  graph can name — a real chat (deep-linkable) or an imported notes file
 *  (owner ruling 2026-09-23: files are birth-sessions too, kind "file").
 *  The prober's session-list tool renders these; the per-session view is
 *  graphSessionPropositions below. Pure derivation over the same ports
 *  the snapshot reads — Teacher's tool handlers call these in-process. */
export interface GraphSessionEntry {
	/** chatId or notes source id ("src_…") — the birth-session key. */
	id: string;
	/** The chat's title, or the file's path — the cluster label's source. */
	name: string;
	/** A real chat (its record still exists) or an imported notes file. */
	kind: "chat" | "file";
	/** When the session began: the chat's createdAt, or the file's
	 *  importedAt. null when no record can date it. */
	createdAt: string | null;
	/** Most recent activity: the chat's updatedAt, or the file's
	 *  importedAt. null when no record can date it. */
	updatedAt: string | null;
	/** How many propositions were BORN in this session (birth-session
	 *  clustering's count — shared/re-encountered nodes count for their
	 *  birth session only). */
	propositions: number;
}

/** The prober's session list: every birth session, most-recently-active
 *  first (undatable records sink, in stable id order). */
export function graphSessionIndex(deps: GraphDeps): GraphSessionEntry[] {
	const counts = new Map<string, number>();
	const born = getGraph(deps.graphStore);
	for (const cluster of birthSessionPartition(born.nodes)) {
		counts.set(cluster.id, cluster.members.length);
	}
	const chats = new Map(deps.chatStore.listChats().map((chat) => [chat.id, chat]));
	const sources = new Map(deps.graphStore.readSources().map((s) => [s.id, s]));
	const entries: GraphSessionEntry[] = [];
	for (const [id, propositions] of counts) {
		const chat = chats.get(id);		if (chat) {
			entries.push({
				id,
				name: chat.title,
				kind: "chat",
				createdAt: chat.createdAt,
				updatedAt: chat.updatedAt,
				propositions,
			});
			continue;
		}
		const source = sources.get(id);
		entries.push({
			id,
			name: source?.filePath ?? id,
			kind: "file",
			createdAt: source?.importedAt ?? null,
			updatedAt: source?.importedAt ?? null,
			propositions,
		});
	}
	return entries.sort(
		(a, b) =>
			(b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") ||
			(b.createdAt ?? "").localeCompare(a.createdAt ?? "") ||
			(a.id < b.id ? -1 : 1),
	);
}

/** One birth proposition of one session — WHAT WAS COVERED there (2026-09-27
 *  cleanup: no understanding levels; assessment is
 *  territory and nothing writes it until that module exists). */
export interface GraphSessionProposition {
	nodeId: string;
	/** The compact handle — the same name the canvas shows. */
	name: string;
}

/** The propositions BORN in one session — what that session first
 *  articulated. Members sorted by node id — deterministic. */
export function graphSessionPropositions(deps: GraphDeps, sessionId: string): GraphSessionProposition[] {
	const born = getGraph(deps.graphStore).nodes.filter((node) => birthSessionOf(node) === sessionId);
	return born
		.map((node) => ({ nodeId: node.id, name: node.name }))
		.sort((a, b) => (a.nodeId < b.nodeId ? -1 : 1));
}

// Re-export: the contract owns the shape; legacy importers still reach it.
export type { EmissionStats };


