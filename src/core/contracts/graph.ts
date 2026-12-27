/** Knowledge graph for teaching sessions and imported notes. Logical
 * arguments and typed associations have distinct evidence and semantics. */

import type { CallUsage, ExtractionRunUsage } from "./chat.ts";
import { parseComposerTokens } from "../composer-tokens.ts";
import { filePathLabel } from "../file-paths.ts";

/** Associations never imply entailment. Directed labels read from → to. */
export const KNOWLEDGE_RELATIONS = ["Voraussetzung für", "Verwandt mit"] as const;
// Map placement is reviewed separately from the evidence behind an assertion.
export const REVIEW_RELATIONS = [...KNOWLEDGE_RELATIONS, "Detail von", "Inhalt von"] as const;
// Historical assertions and review decisions retain their original identity.
export const RELATIONS = [...REVIEW_RELATIONS, "Anwendung von", "Spezialfall von", "Analogie zu", "Gegensatz zu"] as const;
export function isRelatedConcept(relation: GraphRelation["relation"]) {
	return relation !== "Voraussetzung für" && relation !== "Detail von" && relation !== "Inhalt von";
}

export function symmetricRelation(relation: GraphRelation["relation"]) {
	return relation === "Verwandt mit" || relation === "Analogie zu" || relation === "Gegensatz zu";
}
export type GraphRelation = { from: string; to: string; relation: typeof RELATIONS[number] };

export type ExtractedRelation = GraphRelation & { reason: string };
/** Source-scoped assertion. A comparison can later gain direct support.
 * For an inference the source triggered a comparison of two statements. */
export type RelationAssertion = ExtractedRelation & { sourceId: string; inferred?: true };

/** A canvas edge is a typed association or part of a logical argument.
 * Only the latter contributes to logicalEdges. */
export interface GraphEdge {
	relation?: GraphRelation["relation"];
	/** Brief justification for an extracted association. */
	reason?: string;
	inferred?: true;
	from: string;
	to: string;
}

/** Stored argument whose premises jointly entail its conclusion. Independent
 * arguments remain separate chains even when their conclusion is shared.
 * Multi-premise chains produce a derived implication node with the chain's
 * arg_ ID; single-premise chains render as direct arrows. Removing a
 * proposition cascades to chains referencing it. */
export interface GraphChain {
	/** Reviewed inference. Never attributed to a source. */
	inferred?: true;
	/** "arg_" + nanoid-like (store-assigned, the node-minting pattern). */
	id: string;
	/** Node ids of the argument's premises — at least one, jointly
	 *  sufficient. Extractor-local at the wire; node ids after resolution. */
	premises: string[];
	/** The node id the premises jointly imply. */
	conclusion: string;
	/** Every (chat, message) point where this argument was asserted —
	 *  unioned across assertion lines at read time. */
	provenance: ProvenancePoint[];
	createdAt: string;
}

/** Counts merged into graph ledgers by one extraction run, also saved with
 * extraction usage. Older usage records may omit chains and carry edge counts
 * instead; current merges write chain counts. */
export interface EmissionStats {
	/** New graph nodes appended. */
	nodes: number;
	/** New reasoning chains appended. */
	chains?: number;
	/** Newly recorded association assertions. Absent for older runs and zero. */
	relations?: number;
	/** Chains removed by simplification during this merge, separate from new
	 * appends counted in chains. Omitted when none are removed; records without
	 * this field contribute zero removals. */
	droppedChains?: number;
}

/** Source location for a proposition or reasoning-chain assertion. A message
 * ID anchors to a native transcript passage; chat-level and imported-file
 * provenance can omit that anchor by using an empty messageId. */
export interface ProvenancePoint {
	/** Topic suggested by this source when it reuses an existing statement. */
	topic?: GraphNode["initialTopic"];
	/** The chat this point anchors to — or a notes source id ("src_…"):
	 *  imports carry no message anchors (provenance is the file itself,
	 *  recorded through the mapping line + the source record). */
	chatId: string;
	messageId: string;
}

/** Imported notes source processed by the extractor → auditor → merger pipeline.
 * Provenance identifies the file rather than a chat message, and the source
 * owns its extraction usage log. IDs are src_ plus a deterministic file-path
 * hash, so re-importing the same path uses the same source identity. */
export interface NotesSource {
	/** Identifies the exact converted sections eligible for manual continuation. */
	sections?: { count: number; digest: string; budget?: number; pdfDigest?: string; visualPages?: number[] };
	id: string;
	filePath: string;
	subject?: string;
	/** ISO — when this file was imported (the checkpoint's foldedAt). */
	importedAt: string;
	/** Legacy text fingerprint for evidence recovery only. Every explicit
	 * import still processes the whole file. */
	contentFp?: string;
	/** The run's usage log — same append-only discipline as
	 *  ChatRecord.extractions, idempotent per startedAt. */
	extractions?: ExtractionRunUsage[];
}

/** What one cluster-naming refresh did — the namer's ClusterRefreshStats,
 *  contract-shaped so the agent layer needs no contracts import.
 *  Structural twins stay interchangeable. */
export interface NamingRunStats {
	/** Communities the current graph divides into (all sizes). */
	detected: number;
	/** Communities that kept a label via core-survival. */
	claimed: number;
	/** Communities sent to the namer (unnamed, size >= MIN_CLUSTER_SIZE). */
	named: number;
	/** Labeling records actually appended (idempotent dedupe may shrink). */
	appended: number;
}

/** The graph-family format version this build writes and understands
 *  (the format.json sidecar — src/store/graph-format.ts). */
export const CURRENT_GRAPH_FORMAT_VERSION = 1;


export interface GraphNode {
	/** Source-based suggestion at creation. Reviewed placements always take precedence. */
	initialTopic?: { name: string; parent?: string };
	/** Additional node ids grouped under this proposition in the reviewed view. */
	mergedIds?: string[];
	/** Opaque stable id, store-assigned: "n_" + nanoid-like. */
	id: string;
	/** A very short label for the node — a compact handle like a glossary
	 *  headword ("Will to power", "Divine command theory"): what the graph
	 *  shows at a glance. Presentational only — not unique, not an identity
	 *  key, never precise: the statement carries the precision. Set at
	 *  creation (first line defines); a link-append never changes it. */
	name: string;
	/** The minimal proposition — one true, self-contained statement, at
	 *  full precision. The IDENTITY ANCHOR: the auditor recognizes a
	 *  re-encounter by judgment against this (link-or-create), not by
	 *  string matching. Shown in the detail card; the canvas label is the
	 *  name. */
	statement: string;
	/** Verbatim phrasings sessions used for this proposition (the identity
	 *  audit trail — how the world said what the node says). */
	aliases: string[];
	createdAt: string;
	/** Every (chat, message) point where this proposition came up. */
	provenance: ProvenancePoint[];
}

/** sessions.jsonl line for an imported notes part or a legacy chat. */
export interface SessionCheckpoint {
	/** One-based index within a notes import, scoped by source and foldedAt. */
	notesPart?: number;
	chatId: string;
	/** Import timestamp or the chat record's `updatedAt` at the time of the fold. */
	foldedAt: string;
}

/** coverage.jsonl entry marking one extracted message by its extraction-view
 * fingerprint. Uncovered content is derived by comparing current fingerprints;
 * an answer changing a question's view reopens only that message. Chat
 * extraction records message coverage; notes imports use source checkpoints. */
export interface CoverageEntry {
	chatId: string;
	/** sha256 of the message's view lines — "covered" means exactly this. */
	fp: string;
	/** chars/4 estimate of the message's view — display + budgeting. */
	tokens: number;
	/** ISO — when this message's last extraction run merged. */
	foldedAt: string;
}

/** First node line defines identity, later lines add aliases and provenance.
 * Chain assertions fold by premise set and conclusion. Association assertions
 * fold by canonical relation, with independent support per source. Only
 * canvas arrows and junctions are derived. Reviews overlay these ledgers. */

// ─── Extraction findings (extractor output → audit → merger input) ───────────

/** One proposed proposition — a node candidate (or a re-encounter of one). */
export interface ExtractedProposition {
	/** Subject-relative path, e.g. "Mechanik › Statik". */
	topic?: string;
	/** Extractor-local id ("p1", …) referenced by edges. */
	id: string;
	/** A very short label — a few words, a compact handle like a glossary
	 *  headword. Not a sentence, needn't be unique or self-contained: the
	 *  statement carries the precision. Becomes the node's name on create;
	 *  on link, the existing node keeps its name. */
	name: string;
	/** The minimal proposition — a true, self-contained, world-facing
	 *  statement, at full precision. No learner / teacher / session
	 *  references: misconceptions are stated as the true correction, and
	 *  wrongness is never recorded in the graph (2026-09-27: the event
	 *  ledger is gone). */
	statement: string;
	/** Verbatim phrasings the session used. */
	aliases: string[];
	/* Submit-schema slim (owner, 2026-09-28): `messages` and `evidence`
	 * are GONE. The verbatim-quote fields were never persisted and weak
	 * models burned their retries on them ("propositions.0: must be
	 * object" — the stringified-payload collapse). The extractor reports
	 * propositions + structure, nothing else. */
	/** OPTIONAL, SESSION PATH ONLY (owner, 2026-10-13): the message id of
	 *  the ONE teacher passage this proposition came from — the extractor
	 *  copies it from the view's "TEACHER [id]" label (core/coverage.ts
	 *  messageViewLines) and the submit seam validates it against the
	 *  CURRENT batch. The merger stamps it into the node's provenance
	 *  point {chatId, messageId} (new nodes AND link-appends); chains
	 *  stay chat-level. Notes imports and legacy/core callers have none:
	 *  undefined → messageId "" (chat-level), so NO persisted shape or
	 *  format version changes (GraphNode / ProvenancePoint untouched). */
	messageId?: string;
}

/** A source argument may refer to local findings and earlier statements
 * from the same source. The merger resolves both to node ids. */
export interface ExtractedChain {
	/** Proposition ids that JOINTLY entail the conclusion. */
	premises: string[];
	/** The proposition id the premises jointly imply. */
	conclusion: string;
}

/** Source-backed findings. Existing endpoints come from the same-source digest. */
export interface SessionFindings {
	propositions: ExtractedProposition[];
	chains: ExtractedChain[];
	relations?: ExtractedRelation[];
}

/** The same claim under the same conditions, even when reworded. */
export interface IdentityLink {
	id: string;
	linkTo: string;
}

/** The auditor sees statements, never raw passages. Associations with
 * existing candidates are inferences, separate from identity verdicts. */
export interface AuditVerdicts {
	links: IdentityLink[];
	relations?: ExtractedRelation[];
}

/** Rendered cluster in a graph snapshot. Members are proposition node IDs;
 * region geometry is derived from their positions at render time. */
export interface Cluster {
	/** Thematic group, optionally nested under a broader topic. */
	topic?: true;
	parent?: string;
	subjectId?: string;
	/** Full subject name of the originating chat, when available. */
	subjectTitle?: string;
	/** A reviewed heading is independent of the source's display name. */
	reviewedTitle?: true;
	/** Stable topic id or originating session / notes source. */
	id: string;
	/** Effective graph heading, or null when the source has no label. */
	label: string | null;
	/** Node ids, sorted. The renderer computes region centres. */
	members: string[];
}

/** Graph projection containing stored propositions/chains and derived rendering,
 * layout and provenance data. Derived arrows/junctions are not stored arguments. */
export interface GraphSnapshot {
	/** Subject scope by chat or notes source id, including sources too small for a region. */
	sourceSubjects?: Record<string, string>;
	/** Canvas nodes: propositions plus derived implication nodes for multi-premise
	 * chains. Each implication node uses its chain's ID. */
	nodes: GraphNode[];
	/** Propositions after confirmed merges, without geometric junctions. */
	propositions: GraphNode[];
	/** Typed associations plus derived canvas arrows: direct premise → conclusion for single-premise
	 * chains, or premise → implication node → conclusion for multi-premise chains. */
	edges: GraphEdge[];
	/** Derived direct premise → conclusion arrows over proposition IDs only.
	 * Depth calculations use these rather than implication-node geometry. */
	logicalEdges: GraphEdge[];
	/** Joint arguments stay complete during filtering. Their technical ids
	 * remain in the position cache for readers of the derived graph. */
	impLinks: Array<{ id: string; premises: string[]; conclusion: string }>;
	/** Source arguments and explicitly marked, accepted inferences. */
	chains: GraphChain[];
	/** chatId → title, for every chat that touched the graph. */
	sessions: Record<string, string>;
	/** srcId → file path, for every IMPORTED NOTES file that touched the
	 *  graph (the format-agnostic front door): a static provenance entry —
	 *  the detail card shows the path as plain text, not a link. */
	fileSources: Record<string, string>;
	/** nodeId → chatIds that touched the node (click-through provenance). */
	nodeSessions: Record<string, string[]>;
	/** Topic or birth-source groups, including derived junctions.
	 * Small source groups can contribute to a subject without a label. */
	clusters: Cluster[];
	/** World coordinates of statements and joint arguments. */
	positions?: Record<string, Position>;
}

/** A node's resting position in layout space (the positions ledger). */
export interface Position {
	x: number;
	y: number;
}

/** The auto-title's character cap (owner, 2026-10-06): long enough to
 *  stay informative in the sidebar and the top bar, short enough that a
 *  first message never reads as a paragraph. Tunable — one number, one
 *  place. */
export const TITLE_MAX_CHARS = 72;

const titleGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Derive a short chat title from the learner's first message (pure).
 *  Smart truncation (owner, 2026-10-06): the cut snaps to a word boundary
 *  AT OR UNDER the cap — a title never ends mid-word. The one exception
 *  is a single word longer than the cap (rare, but real: identifiers,
 *  URLs): it cuts at the cap, splitting the word. Whitespace collapses to
 *  single spaces first, so boundaries are always single-space boundaries.
 *  Used on chat creation; deterministic so tests can pin it. */
export function titleFromPrompt(prompt: string, subject?: string): string {
	const tokens = parseComposerTokens(prompt);
	const attachment = tokens.find((token) => token.kind === "path");
	const title = attachment
		? tokens.map((token) => token.kind === "path" ? " " : token.text).join("").trim() || filePathLabel(attachment.path)
		: prompt;
	const clean = title.replace(/\s+/g, " ").trim();
	// Keep the learning goal and omit follow-up instructions on long prompts.
	const first = clean.length > TITLE_MAX_CHARS ? clean.split(/(?<=[.!?])\s+/u)[0]! : clean;
	const topic = (first.length >= 12 ? first : clean)
		.replace(/^(?:bitte )?bring(?:e)? mir (?:das )?(?:kapitel )?(\d+(?:\.\d+)*) bei[.!?]?$/i, "Kapitel $1")
		.replace(/^(?:bitte )?erklär(?:e)?(?: mir)? (?:bitte )?(?:der |die |das )?(.+)$/i, "$1");
	const oneLine = subject && !topic.toLowerCase().startsWith(subject.toLowerCase() + " · ") ? subject + " · " + topic : topic;
	if (oneLine.length <= TITLE_MAX_CHARS) return oneLine;
	// Last space among the first TITLE_MAX_CHARS characters; the cut sits
	// before it so no trailing space rides into the title.
	let cut = -1;
	for (let i = TITLE_MAX_CHARS; i > 0; i--) {
		if (oneLine[i - 1] === " ") {
			cut = i - 1;
			break;
		}
	}
	// One long word: no boundary exists under the cap — split it (owner's
	// special case). This also lands correctly when the first word exactly
	// fills the cap: cutting at the cap IS the boundary. The split keeps
	// whole characters (an emoji, a letter with its accents), never half a
	// surrogate pair; a first character already over the cap leaves nothing,
	// and "" lets the caller use its default title.
	if (cut < 0) {
		let head = "";
		for (const { segment } of titleGraphemes.segment(oneLine)) {
			if (head.length + segment.length > TITLE_MAX_CHARS) break;
			head += segment;
		}
		return head ? `${head}…` : "";
	}
	return `${oneLine.slice(0, cut)}…`;
}
