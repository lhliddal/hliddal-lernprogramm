/**
 * GraphStore — the fs JSONL adapter: the append-only ledgers at
 * config.LEDGER_FILES (contracts.ts "v1 emission").
 *   nodes.jsonl     GraphNode        — one line per node write: the FIRST
 *                                      line for an id defines it; a later
 *                                      line with a REPEATED id is a
 *                                      link-append (session phrasings join
 *                                      aliases, provenance unions); reads
 *                                      merge by id (core/graph.ts getGraph)
 *   chains.jsonl    GraphChain       — one line per chain ASSERTION (a second
 *                                      session asserting the same
 *                                      (premises, conclusion) appends
 *                                      another line; readers merge)
 *   relations.jsonl RelationAssertion — a typed connection and its origin
 *   sessions.jsonl  SessionCheckpoint— emission checkpoints (foldedAt)
 *   coverage.jsonl  CoverageEntry    — per-message extraction coverage
 *
 * CHAINS-PRIMARY (owner, 2026-09-30): there is NO edges ledger — the edge
 * view (implication nodes + untyped arrows) is derived in core/graph.ts on
 * every read and never persisted. A stale edges.jsonl left by a pre-chains
 * build is deleted once, here, at adapter load (same doctrine as the
 * events-ledger purge below).
 *
 * Plus config.SOURCES_FILE (sources.json): the imported-notes bookkeeping
 * (NOT a ledger) — one JSON map, src-id → NotesSource, read-modify-write
 * like a chat file. The format-agnostic front door (2026-09-13).
 *
 * Implements core/ports.ts GraphStore. data/graph/* is exclusively this
 * adapter's. Reads are strict against the contracts.ts shapes (the 2026-09-02
 * graph redesign): corrupt lines are skipped, never guessed at — the ledgers
 * are the source of truth and everything else is derived (core/graph.ts,
 * which takes this port as a parameter). Same idioms as src/store/chats.ts:
 * sync fs, no framework.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { GRAPH_REVIEWS_FILE, LEDGER_FILES, POSITIONS_FILE, SOURCES_FILE } from "../../config.ts";
import { clearNoteExcerpts } from "./note-excerpts.ts";
import { assertGraphFormat, ensureGraphFormat } from "./graph-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";
import type {
	GraphChain,
	GraphNode,
	RelationAssertion,
	ExtractionRunUsage,
	NotesSource,
	Position,
	ProvenancePoint,
	CoverageEntry,
	SessionCheckpoint,
} from "../core/contracts.ts";
import { RELATIONS } from "../core/contracts/graph.ts";
import { partId, type ReviewRun } from "../core/graph-review-types.ts";
import type { GraphStore } from "../core/ports.ts";

// ─── JSONL primitives ────────────────────────────────────────────────────────

function appendLine<T>(file: string, record: T): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	fs.appendFileSync(file, `${JSON.stringify(record)}\n`, "utf-8");
}

function readRawLines(file: string): unknown[] {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch {
		return []; // no ledger yet — nothing has ever been emitted
	}
	const out: unknown[] = [];
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		try {
			out.push(JSON.parse(trimmed));
		} catch {
			// Corrupt line: skip rather than fail the whole read — a torn
			// append must never take the home graph down with it.
		}
	}
	return out;
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null;
}

const isString = (v: unknown): v is string => typeof v === "string";

/** Strict shape guards — anything not matching a W4 ledger shape is skipped. */
function readValid<T>(file: string, isValid: (v: unknown) => v is T): T[] {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	return readRawLines(file).filter(isValid);
}

/** Provenance points are (chatId, messageId) pairs — message-granular. */
const isProvenancePoint = (v: unknown): v is ProvenancePoint =>
	isRecord(v) && isString(v.chatId) && isString(v.messageId);


const isGraphNode = (v: unknown): v is GraphNode =>
	isRecord(v) &&
	isString(v.id) &&
	isString(v.name) &&
	isString(v.statement) &&
	Array.isArray(v.aliases) &&
	v.aliases.every(isString) &&
	isString(v.createdAt) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint);

/** A chain line: premises ≥ 1 (a chain IS an argument — bare propositions
 *  ride the node ledger alone), every member a string, conclusion a string.
 *  Endpoint EXISTENCE is the derivation's concern (it drops dangling
 *  chains); the store only shapes. */
const isGraphChain = (v: unknown): v is GraphChain =>
	isRecord(v) &&
	isString(v.id) &&
	Array.isArray(v.premises) &&
	v.premises.length > 0 &&
	v.premises.every(isString) &&
	isString(v.conclusion) &&
	Array.isArray(v.provenance) &&
	v.provenance.every(isProvenancePoint) &&
	isString(v.createdAt);

const isRelationAssertion = (v: unknown): v is RelationAssertion =>
	isRecord(v) && isString(v.from) && isString(v.to) && v.from !== v.to &&
	RELATIONS.some(label => label === v.relation) &&
	isString(v.sourceId) && v.sourceId.trim().length > 0 &&
	isString(v.reason) && v.reason.trim().length > 0 &&
	(v.inferred === undefined || v.inferred === true);

const isCheckpoint = (v: unknown): v is SessionCheckpoint =>
	isRecord(v) && isString(v.chatId) && isString(v.foldedAt);

const isCoverageEntry = (v: unknown): v is CoverageEntry =>
	isRecord(v) && isString(v.chatId) && isString(v.fp) && typeof v.tokens === "number" && isString(v.foldedAt);

// ─── the port implementation ────────────────────────────────────────────────

function isRun(value: unknown): value is ReviewRun {
	if (!isRecord(value) || !isString(value.id) || !isString(value.createdAt)
		|| (value.level !== "quick" && value.level !== "normal" && value.level !== "deep") || !Array.isArray(value.operations)) return false;
	return value.operations.every(op => isRecord(op) && (
		(op.kind === "hide" && isString(op.id)) ||
		(op.kind === "split" && isString(op.id) && Array.isArray(op.parts) && op.parts.length >= 2 &&
			op.parts.every(p => isRecord(p) && isString(p.name) && isString(p.statement))) ||
		(op.kind === "foundation" && isString(op.id) && isString(op.name) && isString(op.statement) &&
			isProvenancePoint(op.source) && Array.isArray(op.dependents) && op.dependents.every(isString) && op.dependents.includes(op.id)) ||
		(op.kind === "assign" && isString(op.id) && (op.subject === null || isString(op.subject))) ||
		((op.kind === "link" || op.kind === "unlink") && isString(op.from) && isString(op.to)
			&& RELATIONS.some(label => label === op.relation)) ||
		(op.kind === "ungroup" && Array.isArray(op.members) && op.members.every(isString)) ||
		((op.kind === "rename" || op.kind === "title") && isString(op.id) && isString(op.name)) ||
		(op.kind === "group" && isString(op.name) && (op.parent === undefined || isString(op.parent))
			&& Array.isArray(op.members) && op.members.every(isString)) ||
		(op.kind === "merge" && isString(op.from) && isString(op.into) && (op.combine === undefined || op.combine === true)) ||
		((op.kind === "derive" || op.kind === "remove") && isString(op.conclusion) && Array.isArray(op.premises) && op.premises.every(isString))
	));
}

export const graphStore: GraphStore & {
	readReviews(): ReviewRun[];
	writeReviews(runs: ReviewRun[]): void;
} = {
	readReviews() {
		assertGraphFormat();
		let raw: string;
		try { raw = fs.readFileSync(GRAPH_REVIEWS_FILE, "utf8"); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw error;
		}
		const runs: unknown = JSON.parse(raw);
		if (!Array.isArray(runs) || !runs.every(isRun)) throw new Error("Invalid graph reviews");
		return runs;
	},
	writeReviews(runs) {
		assertGraphFormat();
		ensureGraphFormat();
		writeFileAtomicSync(GRAPH_REVIEWS_FILE, JSON.stringify(runs) + "\n");
		removeLeftoverTemps(GRAPH_REVIEWS_FILE);
	},
	appendNode(node: GraphNode): void {
		appendLine(LEDGER_FILES.nodes, node);
	},
	/** Raw node lines in append order. A node id may appear on more than
	 *  one line (a later session's LINK-append: phrasings + provenance); the
	 *  derivation (core/graph.ts getGraph) merges lines by id. */
	readNodes(): GraphNode[] {
		return readValid(LEDGER_FILES.nodes, isGraphNode);
	},

	/** Append one chain ASSERTION; readers merge lines by (premises,
	 *  conclusion). */
	appendChain(assertion: GraphChain): void {
		appendLine(LEDGER_FILES.chains, assertion);
	},
	readChains(): GraphChain[] {
		return readValid(LEDGER_FILES.chains, isGraphChain);
	},

	appendRelation(assertion: RelationAssertion): void {
		appendLine(LEDGER_FILES.relations, assertion);
	},
	readRelations(): RelationAssertion[] {
		return readValid(LEDGER_FILES.relations, isRelationAssertion);
	},

	appendCheckpoint(checkpoint: SessionCheckpoint): void {
		appendLine(LEDGER_FILES.sessions, checkpoint);
	},
	readCheckpoints(): SessionCheckpoint[] {
		return readValid(LEDGER_FILES.sessions, isCheckpoint);
	},

	appendCoverage(entry: CoverageEntry): void {
		appendLine(LEDGER_FILES.coverage, entry);
	},
	readCoverage(): CoverageEntry[] {
		return readValid(LEDGER_FILES.coverage, isCoverageEntry);
	},

	// ── imported-notes bookkeeping (config.SOURCES_FILE — a JSON map) ──

	/** Upsert: keeps the existing record's usage log when re-importing. */
	upsertSource(source: NotesSource): void {
		const all = readSourceMap();
		const prev = all[source.id];
		if (prev && prev.importedAt !== source.importedAt) clearNoteExcerpts(source.id);
		all[source.id] = prev ? { ...source, extractions: prev.extractions } : source;
		writeSourceMap(all);
	},
	readSources(): NotesSource[] {
		return Object.values(readSourceMap());
	},
	deleteSources(ids: ReadonlySet<string>): number {
		if (ids.size === 0) return 0;
		const all = readSourceMap();
		let removed = 0;
		for (const id of ids) if (Object.hasOwn(all, id)) {
			clearNoteExcerpts(id);
			delete all[id];
			removed++;
		}
		if (removed === 0) return 0;
		writeFileAtomicSync(SOURCES_FILE, JSON.stringify(all, null, "\t"));
		removeLeftoverTemps(SOURCES_FILE); // crash leftovers would still hold the deleted sources
		return removed;
	},
	/** Idempotent per startedAt — same discipline as chats.appendExtractionUsage. */
	appendSourceUsage(id: string, entry: ExtractionRunUsage): void {
		const all = readSourceMap();
		const source = all[id];
		if (!source) return; // no such source — nothing to bill against
		source.extractions = source.extractions?.some((r) => r.startedAt === entry.startedAt)
			? source.extractions
			: [...(source.extractions ?? []), entry];
		writeSourceMap(all);
	},

	// ── the layout ledger (config.POSITIONS_FILE — a JSON map) ──
	readPositions(layoutKey?: string): Record<string, Position> {
		const cache = readPositionMap(!!layoutKey);
		return !layoutKey || cache.key === layoutKey ? cache.positions : {};
	},
	writePositions(positions: Record<string, Position>, key?: string): void {
		writePositionMap(positions, key);
	},

	/** THE DESTRUCTIVE SEAM (wave 6 session deletion): atomic full-content
	 *  replacement per provided ledger (atomic-write.ts: crashes mid-write
	 *  leave the original ledger and orphan .tmp-* files, never torn
	 *  ledger). Empty arrays write an empty file — a purged ledger reads
	 *  as "nothing yet", same as never-emitted. */
	rewriteLedgers(next): void {
		// Deletion can remove a whole source. A later import at the same
		// path reuses its source id and must not inherit its former heading.
		if (next.nodes) {
			const runs = graphStore.readReviews();
			if (runs.length) {
				const nodes = new Set(next.nodes.map(n => n.id));
				const sources = new Set(next.nodes.flatMap(n => n.provenance.map(p => p.chatId)));
				for (const run of runs) for (const op of run.operations) {
					if (op.kind === "split" && nodes.has(op.id)) op.parts.forEach((_, i) => nodes.add(partId(run.id, op.id, i)));
					if (op.kind === "foundation" && nodes.has(op.id) && sources.has(op.source.chatId)) nodes.add(partId(run.id, op.id, "basis"));
				}
				let changed = false;
				for (const run of runs) {
					const kept = run.operations.filter(op => {
						if (op.kind === "group" || op.kind === "ungroup") {
							const members = op.members.filter(id => nodes.has(id));
							if (members.length !== op.members.length) changed = true;
							op.members = members;
							return members.length > 0;
						}
						if (op.kind === "rename" || op.kind === "hide" || op.kind === "split") return nodes.has(op.id);
						if (op.kind === "foundation") return nodes.has(partId(run.id, op.id, "basis"));
						if (op.kind === "title" || op.kind === "assign") return sources.has(op.id);
						return true;
					});
					if (kept.length !== run.operations.length) changed = true;
					run.operations = kept;
				}
				if (changed) graphStore.writeReviews(runs.filter(r => r.operations.length));
			}
		}
		const files = {
			nodes: LEDGER_FILES.nodes,
			chains: LEDGER_FILES.chains,
			relations: LEDGER_FILES.relations,
			coverage: LEDGER_FILES.coverage,
			checkpoints: LEDGER_FILES.sessions,
		} as const;
		for (const [key, records] of Object.entries(next) as [keyof typeof files, unknown[]][]) {
			const file = files[key];
			fs.mkdirSync(path.dirname(file), { recursive: true });
			// JSONL: one record per line, trailing newline — the reader
			// must see exactly what appendLine would have written.
			const body = records.map((record) => JSON.stringify(record)).join("\n") + (records.length > 0 ? "\n" : "");
			writeFileAtomicSync(file, body);
			removeLeftoverTemps(file); // crash leftovers would still hold the purged records
		}
	},
};

/** The layout version belongs to the rebuildable position cache only. */
const LAYOUT = "canvas-3";
function readPositionMap(initializing = false): { positions: Record<string, Position>; key?: string } {
	const positions: Record<string, Position> = {};
	try {
		const parsed: unknown = JSON.parse(fs.readFileSync(POSITIONS_FILE, "utf-8"));
		if (isRecord(parsed) && isRecord(parsed.positions)) {
			for (const [id, value] of Object.entries(parsed.positions)) {
				if (isPosition(value)) positions[id] = { x: value.x, y: value.y };
			}
			const key = parsed.layout === LAYOUT && typeof parsed.key === "string" ? parsed.key : undefined;
			return { positions, key };
		}
	} catch (error) {
		if (initializing && !(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	return { positions };
}

function writePositionMap(positions: Record<string, Position>, key?: string): void {
	fs.mkdirSync(path.dirname(POSITIONS_FILE), { recursive: true });
	writeFileAtomicSync(POSITIONS_FILE, JSON.stringify({ positions, key, layout: LAYOUT, updatedAt: new Date().toISOString() }, null, "\t"));
}

const isPosition = (v: unknown): v is Position =>
	isRecord(v) && typeof v.x === "number" && Number.isFinite(v.x) && typeof v.y === "number" && Number.isFinite(v.y);

/** sources.json — { id: NotesSource }. Read-modify-write, NOT append-only:
 *  the usage log lives inside the record (like a chat's JSON file). */
function readSourceMap(): Record<string, NotesSource> {
	assertGraphFormat(); // honest refusal on a newer-stamped data dir
	let raw: string;
	try {
		raw = fs.readFileSync(SOURCES_FILE, "utf-8");
	} catch {
		return {};
	}
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed)) return {};
		const out: Record<string, NotesSource> = {};
		for (const [id, value] of Object.entries(parsed)) {
			if (isNotesSource(value)) out[id] = value;
		}
		return out;
	} catch {
		return {};
	}
}

function writeSourceMap(map: Record<string, NotesSource>): void {
	fs.mkdirSync(path.dirname(SOURCES_FILE), { recursive: true });
	ensureGraphFormat(); // the lazy format stamp (graph-format.ts)
	writeFileAtomicSync(SOURCES_FILE, JSON.stringify(map, null, "\t"), { allowInPlaceFallback: true });
}

// ─── one-way purges at adapter load: dead ledgers are exactly the confusion
// the cleanup removes (owner doctrine — nothing reads them, nothing writes
// them, a stale file lying around is a lie). ────────────────────────────────
{
	const graphDir = path.dirname(LEDGER_FILES.nodes);
	for (const legacy of ["edges.jsonl", "events.jsonl"]) {
		// Runtime user records are not assets for instrumentation's build trace.
		const file = path.join(/* turbopackIgnore: true */ graphDir, legacy);
		try {
			if (fs.existsSync(/* turbopackIgnore: true */ file)) {
				fs.rmSync(file);
				console.info(`[graph-store] purged legacy ledger: ${file}`);
			}
		} catch (err) {
			console.warn(`[graph-store] could not purge legacy ledger ${file}:`, err);
		}
	}
}

const isNotesSource = (v: unknown): v is NotesSource =>
	isRecord(v) && isString(v.id) && isString(v.filePath) && isString(v.importedAt);
