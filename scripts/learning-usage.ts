/** Read-only, local analysis. See docs/development.md#local-learning-usage.
 * Only derived numbers and control fields leave this process, never chat content. */
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { PATHS } from "../config.ts";
import type { CallUsage, ChatRecord, TurnUsage } from "../src/core/contracts/chat.ts";
import { isPdfAccess, pdfPageRanges, type JobRecord } from "../src/core/contracts/jobs.ts";
import { measuredContextTokens } from "../src/core/context-usage.ts";
import { failedOutputCallIds, userFacingTextOf, type LhMessage } from "../src/core/native-messages.ts";
import { sumSteps } from "../src/core/prices.ts";

// Unknown counts are not savings. A partial sum would bias old/new comparisons.
const sum = (ns: (number | undefined)[]) => ns.length && ns.every(n => n !== undefined && Number.isFinite(n) && n >= 0)
	? ns.reduce<number>((s, n) => s + n!, 0) : undefined;
function tokens(calls: CallUsage[]) {
	const reported = sumSteps(calls);
	const complete = (k: keyof CallUsage) => calls.every(c => Number.isSafeInteger(c[k]) && c[k]! >= 0) ? reported[k] : undefined;
	const fresh = complete("inputTokens"), read = complete("cacheReadTokens"), write = complete("cacheWriteTokens");
	const input = sum([fresh, read, write]);
	return {
		fresh, read, write, input, nonRead: sum([fresh, write]), output: complete("outputTokens"), reasoning: complete("reasoningTokens"),
		reusePct: input && read !== undefined ? Math.round(1000 * read / input) / 10 : undefined
	};
}

// Tool timestamps are end times. Parallel local calls must not count twice.
function toolTime(intervals: [number, number][]) {
	let end = 0, ms = 0;
	for (const [a, b] of intervals.sort((x, y) => x[0] - y[0])) {
		ms += Math.max(0, b - Math.max(end, a));
		end = Math.max(end, b);
	}
	return ms;
}

function sourceHistory(positions: Map<string, number>) {
	const editions = new Map<string, number>();
	const lastImage = new Map<string, number>();
	const lastText = new Map<string, number>();
	const pending = new Map<number, Set<number>>();
	let cut = -1;
	function visit(messages: LhMessage[], start: number) {
		const events = [];
		let images = 0, textPages = 0, crops = 0, repeatImages = 0, afterCut = 0, repeatText = 0;
		let overlaps = 0, resolved = 0, chars = 0, failures = 0, untracked = 0, fromPreviousTurn = 0;
		for (const [index, m] of messages.entries()) {
			if (m.role === "custom" && m.customType === "compaction") {
				const keptId = (m.details as { firstKeptMessageId?: string } | undefined)?.firstKeptMessageId;
				if (keptId) cut = positions.get(keptId) ?? -1;
				continue;
			}
			if (m.role !== "toolResult" || m.toolName !== "pdf") continue;
			const size = m.content.reduce((n, b) => n + (b.type === "text" ? b.text.length : 0), 0);
			chars += size;
			if (m.isError) { failures++; continue; }
			if (!isPdfAccess(m.details)) { untracked++; continue; }
			const { edition, action, coverage: c, selection } = m.details;
			if (!editions.has(edition)) editions.set(edition, editions.size + 1);
			const document = editions.get(edition)!;
			const gaps = pending.get(document) ?? new Set<number>();
			pending.set(document, gaps);
			const key = (n: number) => edition + "/" + n;
			const repeated: number[] = [];
			const repeatedText: number[] = [];
			const zooms = new Set(c.cropped);
			for (const n of [...(c.deferred ?? []), ...c.missingVisual]) gaps.add(n);
			for (const n of c.visual) {
				if (zooms.has(n)) { crops++; continue; }
				images++;
				if (gaps.delete(n)) resolved++;
				const previous = lastImage.get(key(n));
				if (previous !== undefined) {
					repeated.push(n);
					repeatImages++;
					if (previous < start) fromPreviousTurn++;
					if (previous < cut) afterCut++;
				}
				if (lastText.has(key(n))) overlaps++;
				lastImage.set(key(n), start + index);
			}
			for (const n of c.text) {
				textPages++;
				if (lastText.has(key(n))) { repeatText++; repeatedText.push(n); }
				if (lastImage.has(key(n))) overlaps++;
				lastText.set(key(n), start + index);
			}
			events.push({
				document, action, chars: size, totalPages: c.total, consulted: pdfPageRanges(m.details.pagesConsulted),
				images: pdfPageRanges(c.visual), text: pdfPageRanges(c.text), typst: pdfPageRanges(c.typst),
				crops: pdfPageRanges(c.cropped ?? []), repeated: pdfPageRanges(repeated),
				repeatedText: pdfPageRanges(repeatedText), partial: pdfPageRanges(c.partial),
				deferred: pdfPageRanges(c.deferred ?? []), missing: pdfPageRanges(c.missingVisual),
				noText: pdfPageRanges(c.noText ?? []), selection
			});
		}
		return {
			calls: events.length + failures + untracked, failures, untracked, images, textPages, crops, repeatImages, fromPreviousTurn,
			repeatText, afterCut, overlaps, chars, resolved, pending: [...pending.values()].reduce((s, p) => s + p.size, 0),
			...(events.length ? { unresolved: unresolved() } : {}), events
		};
	}
	const unresolved = () => [...pending].filter(([, pages]) => pages.size).map(([document, pages]) =>
		({ document, pages: pdfPageRanges([...pages]) }));
	return { visit, unresolved };
}

export function analyseChat(record: ChatRecord, jobs: JobRecord[] = []) {
	const { messages, turns = [] } = record;
	const positions = new Map(messages.map((m, i) => [m.id, i]));
	const sides = new Set(record.sideChats?.flatMap(thread => thread.messages.map(m => m.id)));
	const history = sourceHistory(positions);
	const extra: { kind: string; model?: string; ms?: number; at: string; totals: ReturnType<typeof tokens> }[] = [];
	const anchors = new Map<number, TurnUsage>();
	for (const turn of turns) {
		const index = turn.messageId ? positions.get(turn.messageId) : undefined;
		const m = index === undefined ? undefined : messages[index];
		if (index !== undefined && m?.role === "assistant" && !anchors.has(index)) {
			anchors.set(index, turn);
			continue;
		}
		const kind = turn.kind === "preparation" ? "preparation" : m?.role === "custom" && m.customType === "compaction"
			? "compaction" : turn.messageId && sides.has(turn.messageId) ? "side" : "unlinked";
		extra.push({ kind, model: turn.model, ms: turn.durationMs, at: turn.at, totals: tokens(turn.steps) });
	}
	const extractionCalls = [];
	for (const run of record.extractions ?? []) {
		for (const [kind, stage] of Object.entries(run.stages)) {
			extractionCalls.push(...stage.steps);
			extra.push({ kind, model: stage.model, at: run.at, totals: tokens(stage.steps) });
		}
	}
	const workers = jobs.filter(j => j.chatId === record.id);
	for (const job of workers) {
		extra.push({
			kind: job.kind, model: job.usage?.model, at: job.updatedAt, ms: Date.parse(job.updatedAt) - Date.parse(job.createdAt),
			totals: tokens(job.usage ? [job.usage] : [])
		});
	}
	const rows = [];
	let current: TurnUsage | undefined, first = 0;
	for (let i = 0; i <= messages.length; i++) {
		const m = messages[i];
		const next = anchors.get(i);
		// A user steer can arrive between calls inside a single recorded turn.
		if (!next && m && !(m.role === "custom" && m.customType === "compaction")) continue;
		if (current) {
			const batch = messages.slice(first, i);
			const failed = failedOutputCallIds(batch);
			const toolTimes: [number, number][] = [];
			let toolCalls = 0, errors = 0, answerChars = 0, sessionQueries = 0, toolChars = 0;
			const assistantMs = [];
			const toolGroups = new Map<string, { calls: number; chars: number; ms: (number | undefined)[] }>();
			for (const part of batch) {
				if (part.role === "assistant") {
					answerChars += userFacingTextOf(part.content, failed).join("").length;
					assistantMs.push(part.durationMs);
					if (part.stopReason === "error" || part.stopReason === "aborted") errors++;
				}
				if (part.role !== "toolResult") continue;
				toolCalls++;
				if (part.isError) errors++;
				if (part.toolName === "grep_sessions" || part.toolName === "query_sessions") sessionQueries++;
				const name = ["pdf", "send_to_user", "visual", "demo", "query_sessions", "grep_sessions", "read", "ls", "find", "web_search", "web_fetch"].includes(part.toolName) ? part.toolName : "other";
				const group = toolGroups.get(name) ?? { calls: 0, chars: 0, ms: [] };
				const chars = part.content.reduce((n, b) => n + (b.type === "text" ? b.text.length : 0), 0);
				toolChars += chars;
				group.calls++;
				group.chars += chars;
				group.ms.push(part.durationMs);
				toolGroups.set(name, group);
				if (part.durationMs !== undefined) toolTimes.push([part.timestamp - part.durationMs, part.timestamp]);
			}
			const calls = current.steps.filter(c => [c.inputTokens, c.outputTokens, c.cacheReadTokens, c.cacheWriteTokens].some(n => n && n > 0));
			const firstMessage = messages[first]!;
			const prefix = messages[first - 1];
			const ms = Date.parse(current.at) - firstMessage.timestamp;
			const context = current.contextMetrics;
			const claudeReuse = context?.claudeReuse ?? (context?.claudeResumed ? "resumed" : undefined);
			// A transcript step may be a zero-usage fragment of a parallel tool batch.
			// Count only reported model steps before the first public assistant message.
			// Routing and aggregate provider usage need not line up with that transcript.
			const assistants = batch.filter(m => m.role === "assistant" && m.usage && m.usage.totalTokens > 0);
			const aligned = assistants.length === calls.length && assistants.every((m, j) => m.role === "assistant" &&
				m.usage.output === calls[j]!.outputTokens && m.usage.input === calls[j]!.inputTokens &&
				m.usage.cacheRead === calls[j]!.cacheReadTokens && m.usage.cacheWrite === calls[j]!.cacheWriteTokens);
			const firstPublic = current.firstTextMs !== undefined && aligned && !failed.size
				? assistants.findIndex(m => m.role === "assistant" && userFacingTextOf(m.content, failed).length > 0) : -1;
			const receipts = aligned ? calls.filter((_, j) => assistants[j]!.claudeReceipt) : [];
			const receipt = receipts.length ? tokens(receipts) : undefined;
			const receiptInput = aligned && context?.claudeReuse && !receipts.length ? 0 : receipt?.input;
			// Older Claude logs wrote a fallback zero even when no split was reported.
			const write1h = current.model.startsWith("claude-code:") && !context?.claudeReuse ? undefined : sumSteps(calls).cacheWrite1hTokens;
			const pdf = history.visit(batch, first);
			const reloadedWithEmptyProjection = context
				? (context.first.pdfImages === 0 ? pdf.fromPreviousTurn : 0) : undefined;
			rows.push({
				turn: rows.length + 1, at: current.at, model: current.model,
				trigger: context?.trigger ?? (prefix?.role === "user" ? "after-user" : "other"),
				thinking: firstMessage.role === "assistant" ? firstMessage.thinkingLevel : undefined,
				firstTextMs: current.firstTextMs, firstVisibleTextMs: current.firstVisibleTextMs, durationMs: current.durationMs,
				stepsBeforeText: firstPublic < 0 ? undefined : firstPublic, claudeReuse, write1h, receipt, receiptInput,
				assistantStartToSaveMs: ms >= 0 ? ms : undefined,
				assistantMs: sum(assistantMs), toolMs: toolCalls === toolTimes.length ? toolTime(toolTimes) : undefined,
				toolCalls, errors, sessionQueries, toolChars, answerChars, stepsWithUsage: calls.length,
				tools: [...toolGroups].map(([name, g]) => ({ name, calls: g.calls, chars: g.chars, workMs: sum(g.ms) })),
				totals: tokens(current.steps), firstWrite: calls[0]?.cacheWriteTokens,
				measuredContext: measuredContextTokens(batch, undefined, true) ?? undefined, context, pdf, reloadedWithEmptyProjection
			});
		}
		if (m?.role === "custom" && m.customType === "compaction") history.visit([m], i);
		current = next;
		first = i;
	}
	const primary = [...anchors.values()].flatMap(t => t.steps);
	const totals = tokens(primary);
	return {
		id: record.id, updatedAt: record.updatedAt, turns: rows.length, totals, allTurns: tokens(turns.flatMap(t => t.steps)),
		graph: tokens(extractionCalls), graphMs: sum((record.extractions ?? []).map(r => r.durationMs)),
		jobs: workers.length, jobTokens: workers.every(j => j.usage) ? tokens(workers.map(j => j.usage!)) : undefined,
		graphRuns: record.extractions?.map(e => ({ at: e.at, ms: e.durationMs, nodes: e.stats?.nodes, chains: e.stats?.chains })),
		unresolved: history.unresolved(), rows, extra
	};
}

type Report = ReturnType<typeof analyseChat>;
type Row = Report["rows"][number];

function median(values: (number | undefined)[]) {
	const sorted = values.filter((x): x is number => x !== undefined).sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length ? (sorted[mid]! + sorted[sorted.length - 1 - mid]!) / 2 : undefined;
}

function overview(rows: Row[]) {
	const total = (f: (row: Row) => number | undefined) => sum(rows.map(f));
	const untracked = total(r => r.pdf.untracked);
	const pages = (f: (row: Row) => number | undefined) => untracked ? undefined : total(f);
	return {
		turns: rows.length, firstTextSamples: rows.filter(r => r.firstTextMs !== undefined).length,
		medianFirstTextMs: median(rows.map(r => r.firstTextMs)),
		visibleSamples: rows.filter(r => r.firstVisibleTextMs !== undefined).length,
		medianFirstVisibleTextMs: median(rows.map(r => r.firstVisibleTextMs)),
		medianStepsBeforeText: median(rows.map(r => r.stepsBeforeText)),
		nonRead: total(r => r.totals.nonRead), write1h: total(r => r.write1h),
		receiptInput: total(r => r.receiptInput),
		durationSamples: rows.filter(r => r.durationMs !== undefined).length,
		medianDurationMs: median(rows.map(r => r.durationMs)),
		medianToolMs: median(rows.map(r => r.toolMs)),
		medianAssistantStartToSaveMs: median(rows.map(r => r.assistantStartToSaveMs)),
		input: total(r => r.totals.input), fresh: total(r => r.totals.fresh), read: total(r => r.totals.read),
		write: total(r => r.totals.write), output: total(r => r.totals.output),
		stepsWithUsage: total(r => r.stepsWithUsage), errors: total(r => r.errors),
		sessionQueries: total(r => r.sessionQueries),
		claudeResumes: total(r => r.context ? Number(r.claudeReuse === "resumed") : undefined),
		pdfCalls: total(r => r.pdf.calls), pdfChars: total(r => r.pdf.chars), pdfCallsWithoutCoverage: untracked,
		images: pages(r => r.pdf.images), repeatImages: pages(r => r.pdf.repeatImages), repeatText: pages(r => r.pdf.repeatText),
		pendingThroughTurn: untracked ? undefined : rows.at(-1)?.pdf.pending, reloadedAfterCut: pages(r => r.pdf.afterCut),
		reloadedWithEmptyProjection: pages(r => r.reloadedWithEmptyProjection),
		archivedPdfChars: total(r => r.context?.first.archivedPdfChars),
		medianPeakPdfImages: median(rows.map(r => r.context?.peakPdfImages)),
		medianContextTokens: median(rows.map(r => r.measuredContext)),
		assistantChars: total(r => r.answerChars), toolChars: total(r => r.toolChars),
	};
}

export function compare(before: Row[], after: Row[]) {
	const a = overview(before), b = overview(after);
	return Object.entries(a).map(([field, baseline]) => {
		const trial = b[field as keyof typeof b];
		const delta = trial !== undefined && baseline !== undefined ? trial - baseline : undefined;
		return { field, baseline, trial, delta, pct: baseline && delta !== undefined ? Math.round(delta * 1000 / baseline) / 10 : undefined };
	});
}

function* loadRecords<T>(dir: string, ids?: Set<string>) {
	for (const f of readdirSync(dir, { withFileTypes: true })) {
		if (!f.isFile() || !f.name.endsWith(".json") || (ids && !ids.has(f.name.slice(0, -5)))) continue;
		try { yield JSON.parse(readFileSync(join(dir, f.name), "utf8")) as T; }
		catch { throw Error("Unreadable local record. Comparison stopped to avoid partial totals."); }
	}
}

function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true, options: {
			mac: { type: "boolean" }, json: { type: "boolean" }, compare: { type: "boolean" }, help: { type: "boolean" },
		}
	});
	if (values.help) {
		console.log("node --import tsx scripts/learning-usage.ts [--mac] [--json] [CHAT_ID ...] | --compare CHAT_ID[:TURN] CHAT_ID[:TURN]");
		return;
	}
	if (values.compare && positionals.length !== 2) throw Error("Specify a baseline and a trial, e.g. chat_a:1 chat_b:1");
	const root = values.mac ? join(homedir(), "Library/Application Support/Hliddal Lernprogramm/data") : PATHS.data;
	const requested = positionals.map(s => {
		const [id, n, other] = s.split(":");
		if (!id || (n !== undefined && (!values.compare || !/^[1-9]\d*$/.test(n))) || other !== undefined) throw Error("Invalid chat or turn");
		return { id, n: n ? Number(n) : undefined };
	});
	const jobDir = join(root, "jobs");
	let jobs: JobRecord[] = [];
	try { jobs = [...loadRecords<JobRecord>(jobDir)]; }
	catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
	const records = loadRecords<ChatRecord>(join(root, "chats"), requested.length ? new Set(requested.map(r => r.id)) : undefined);
	const reports = Array.from(records, c => analyseChat(c, jobs)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	const selected = requested.map(({ id, n }) => {
		const report = reports.find(r => r.id === id);
		if (!report) throw Error("Chat not found");
		const rows = n === undefined ? report.rows : report.rows.filter(r => r.turn === n);
		if (!rows.length) throw Error("No matching recorded turns");
		return rows;
	});
	if (values.compare) {
		const [a, b] = selected as [Row[], Row[]];
		const diff = compare(a, b);
		const groups = (rows: Row[]) => [...new Set(rows.map(r => [r.model, r.thinking, r.context?.mode, r.context?.references].join("/")))];
		const scope = { baseline: groups(a), trial: groups(b) };
		if (values.json) console.log(JSON.stringify({ scope, diff }));
		else { console.log(scope); console.table(diff); }
		return;
	}
	if (values.json) { console.log(JSON.stringify(reports)); return; }
	if (!requested.length) {
		console.table(reports.map(r => ({
			chat: r.id, turns: r.turns, input: r.totals.input, cacheWrite: r.totals.write,
			output: r.totals.output, graphOutput: r.graph.output, jobs: r.jobs, jobOutput: r.jobTokens?.output,
			pdf: r.rows.reduce((n, t) => n + t.pdf.calls, 0),
			repeated: r.rows.some(t => t.pdf.untracked) ? "?" : r.rows.reduce((n, t) => n + t.pdf.repeatImages, 0)
		})));
		return;
	}
	for (const r of reports) {
		console.log(r.id, "· ms · ? = nicht gemessen · * = ab erstem Assistentenschritt bis Speicherung");
		console.table(r.rows.map(t => ({
			turn: t.turn, model: t.model, first: t.firstTextMs ?? "?", visible: t.firstVisibleTextMs ?? "?",
			before: t.stepsBeforeText ?? "?", receiptInput: t.receiptInput, write1h: t.write1h,
			ms: t.durationMs ?? (t.assistantStartToSaveMs === undefined ? "?" : t.assistantStartToSaveMs + "*"),
			toolsMs: t.toolMs, steps: t.stepsWithUsage, ...t.totals, pdf: t.pdf.calls, errors: t.errors,
			images: t.pdf.untracked ? "?" : t.pdf.images, repeated: t.pdf.untracked ? "?" : t.pdf.repeatImages,
			pending: t.pdf.untracked ? "?" : t.pdf.pending, afterCut: t.pdf.untracked ? "?" : t.pdf.afterCut,
			reuse: t.claudeReuse
		})));
		if (r.unresolved.length) console.log("Offene Bildabrufe am Chatende", r.unresolved);
		if (r.extra.length) console.table(r.extra.map(t => ({ kind: t.kind, model: t.model, ...t.totals })));
	}
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
