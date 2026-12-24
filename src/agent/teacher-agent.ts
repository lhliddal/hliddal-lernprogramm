import { bindSourcePaths, type SourceRefs } from "./tools/source-refs.ts";
import { composeIlmInstructions, composeIlmSourceInstructions, composePracticeHelpGuidance, referenceReminder } from "./ilm/instructions.ts";
import { composeProbeGuidance, composeTeachGuidance, LEARNER_PRESENTATION_GUIDANCE, type TeachGuidanceOptions } from "./ilm-teach-settings.ts";
import { createAppAgent } from "./app-agent.ts";
import { ANTIGRAVITY_PROVIDER } from "./antigravity/constants.ts";
import type { AcpFrontendOptions } from "./antigravity/acp-agent.ts";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, questionResult } from "./tool-execute.ts";
import { createLocalPdfTool } from "./tools/local-pdf.ts";
import { isPdfAccess, pdfPageRanges } from "../core/contracts/jobs.ts";
import { SUM_POINTS_TOOL } from "../core/points.ts";
import { providerEventObserver } from "./provider-events.ts";
import {
	createAssistantMessageEventStream,
	type Api,
	type AssistantMessage,
	type Message,
	type Model,
	type StreamFunction,
	type ToolResultMessage,
	type Usage,
} from "@earendil-works/pi-ai";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { PATHS } from "../../config.ts";
import { APP_IDENTITY, piEngineFor, type PiEngine } from "./models.ts";
import { effectivePromptSegments, promptSegmentText, SAVED_SESSION_EVIDENCE_SEGMENT, type PromptRole } from "./prompt-segments.ts";
import {
	askUserQuestionTool,
	createProberTools,
	createTeacherTools,
	type ProbeDoneContext,
	type ProberToolContext,
	type TeacherToolContext,
} from "./tools.ts";
import { practiceTools, createPracticeGate, type PracticeGate, type PracticeToolContext } from "./tools/practice.ts";
import { proberGraphTools, type GraphToolContext } from "./tools/graph.ts";
import { pluginProblemTools, isPluginProblemPoseAcknowledgment, type NativePluginProblemContribution } from "./plugin-problem-tools.ts";
import { healToolRecord, withArgumentHeal } from "./tools/heal.ts";
import { sendToUserApplies, sendToUserTool } from "./tools/send-to-user.ts";
import { createQuerySessionsTool } from "./tools/query-sessions.ts";
import { createGrepSessionsTool, GREP_SESSIONS_TOOL } from "./tools/grep-sessions.ts";
import type { SessionMemory } from "../core/session-evidence.ts";
import { makeNarrationGuard, narrationGuardApplies, SEND_TO_USER_DELIVERY_RULE } from "./narration-guard.ts";
import { createReadTool, readTool } from "./tools/read.ts";
import { isolatedSourceTools } from "./tools/isolated-sources.ts";
import { planPositionTool } from "./tools/plan-position.ts";
import type { ReferenceMode } from "../core/settings.ts";
import type { ChatStore } from "../core/ports.ts";
import { quizInputObject, quizInputProblems } from "../core/question-core.ts";
import { filterEnabledTools, QUERY_SESSIONS_TOOL, QUESTION_TOOLS, TOGGLEABLE_TOOLS, type EnabledTools } from "../core/pending.ts";
import type { PluginToolContext } from "../core/plugins.ts";
import { isPdfDispatch, pdfResultForHistory, toLlmMessages, nativeInputCause, PRACTICE_PROBLEM_TOOL } from "../core/native-messages.ts";
import type { ChatGPTRequestCycle } from "./chatgpt-request-cycle.ts";
import { usageWasAdmitted } from "./subscription-request-cycle.ts";
import { PluginQuestionLedger, type NativePluginQuestionContribution } from "./plugin-question-tools.ts";

/**
 * The two teaching-side agents (docs/archive/probe-teach-split.md): the PROBER and
 * the TEACHER. Same transcript, different prompts and tool sets; the
 * chat-handler constructs ONE per request off the transcript's seam
 * (probe_done = teacher) — the STATELESS per-turn engine (docs/
 * docs/archive/pi-engine-swap.md §2): the persisted record is the source of truth, the
 * agent is rebuilt from it every POST and discarded at turn end.
 *
 * Engines are injectable so tests can pass a scripted faux engine and drive
 * deterministic lessons (see tests/chat-flow.test.ts).
 *
 * Prompt composition is defined in prompt-segments.ts. ILM runs on the
 * teacher engine with its own instructions and without the lesson lifecycle.
 */
export type AgentKind = "prober" | "teacher" | "practice";

/** Reserve conversation builtins even when role/mechanics/settings gates hide them.
 * New builtin names must join this catalog; actual turn tools are reserved too. */
export const CONVERSATION_TOOL_NAMES = Object.freeze([
	...QUESTION_TOOLS, ...TOGGLEABLE_TOOLS, QUERY_SESSIONS_TOOL, GREP_SESSIONS_TOOL, "probe_done", "read", "ls", "find", "grep",
	"plan_init", "plan_position", "list_sessions", "list_propositions", "problem", "conclude", sendToUserTool.name, SUM_POINTS_TOOL,
] as const);

/** Tool guidance and its overrides follow the registered capabilities. Bare
 * source previews have no registry and show the full role, except memory. */
export function composeInstructions(kind: PromptRole, switches?: Record<string, boolean>, hasSessionMemory = false,
	names?: ReadonlySet<string>, referenceMode?: ReferenceMode): string {
	const guidance = effectivePromptSegments(kind, switches ?? {})
		.filter(segment => hasSessionMemory || segment.path !== SAVED_SESSION_EVIDENCE_SEGMENT)
		.map(segment => promptSegmentText(segment, names));
	if (kind === "ilm") guidance.push(composeIlmInstructions(referenceMode));
	return guidance.filter(Boolean).join("\n\n---\n\n");
}

// Money channel (wave 4): the chat-handler passes a per-turn collector;
// every model call's usage lands in the chat record's turns log
// (ChatStore.appendTurnUsage). The narrow param keeps the seam honest.
export type StepUsageCollector = (usage: Usage) => void;

/** Per-request construction options (the handler wires all of these). */
export interface AgentBuildOptions {
	/** Personal hybrid strategy settings, applied only to new hybrid sessions. */
	teachGuidance?: TeachGuidanceOptions;
	practiceHelp?: boolean;
	personalSources?: boolean;
	subjectContext?: string;
	/** Model-only navigation aid for the first question. Never part of history. */
	orientation?: string;
	sourceRefs?: SourceRefs;
	referenceMode?: ReferenceMode;
	staleBriefs?: ReadonlyMap<string, string>;
	revealedSolution?: string;
	isolated?: boolean;
	isolatedSourceStore?: Pick<ChatStore, "getChat">;
	ilm?: boolean;
	/** Model + stream function — tests inject a scripted faux engine. */
	engine?: PiEngine;
	callPurpose?: { background: boolean };
	requestCycle?: ChatGPTRequestCycle;
	/** Native session cache authority remains with the server-owned record. */
	acpResume?: Pick<AcpFrontendOptions, "resume" | "invalidateResume" | "historyHandoff" | "strictHistoryConfiguration">;
	/** Tentative context is consumed only when the native prompt was sent. */
	onNativePromptDispatched?: (messages: readonly AgentMessage[]) => void;
	/** Offline ACP transport fixture, analogous to an injected Pi stream. */
	runAcp?: AcpFrontendOptions["runAcp"];
	/** The initial transcript, as pi messages (the record IS agent state). */
	messages?: AgentMessage[];
	/** Money channel: one call per model request. */
	onUsage?: StepUsageCollector;
	/** Append-only reference updates before each already-scheduled internal
	 * model call. Does not schedule an extra call or interrupt live output. */
	contextUpdates?: (messages: readonly AgentMessage[]) => AgentMessage[];
	/** Validate the actual selected context after prepared/queued messages
	 * join, before dispatch. Throws through the SDK's normal failed-response
	 * lifecycle, never through the conversion seam. */
	validateContext?: (messages: readonly AgentMessage[]) => void;
	/** Tests may pass a bare tool registry to drive deterministic flows.
	 *  An explicit registry is NEVER toggle-filtered — the caller owns it. */
	tools?: Record<string, AgentTool<any>>;
	/** Server-owned per-turn resolver. Additive only; explicit tools test overrides
	 * bypass contributions entirely. No conversation identity means no factory call. */
	pluginContributions?: (context: PluginToolContext, reservedToolNames: readonly string[]) => {
		instructions: readonly string[];
		tools: readonly AgentTool<any>[];
		questionTypes?: readonly NativePluginQuestionContribution[];
		problemTypes?: readonly NativePluginProblemContribution[];
	};
	/** Per-user tool settings from chat-handler. An explicit false hides
	 *  the affected builtin; the main-session memory tools share one switch. */
	toolToggles?: EnabledTools;
	/** Host read ports supplied together, only for main session turns. */
	sessionMemory?: SessionMemory;
	/** Per-segment system-prompt override SWITCHES (the settings record's
	 *  agent.prompts map, absent key = off — same keys the settings routes
	 *  and effectivePromptSegments use). Provided → the prompt composes
	 *  fresh per turn, honoring enabled overrides (switch on + file
	 *  exists); absent → the cached pure-source composition. */
	promptSwitches?: Record<string, boolean>;
	/** Native conversation identity: the existing persisted chat id, reused
	 * across reconstructed prober, teacher, and practice Agents.
	 * Debug: when set AND LH_PROVIDER_EVENTS=1, raw provider stream events
	 *  (pre-normalization) append to data/debug/provider-events/
	 *  <chatId>.jsonl via providerEventObserver — the GLM-truncation /
	 *  DeepSeek-id incident layer. Absent or env-off → no observer. */
	chatId?: string;
}

/**
 * The turn's question-stop rule (docs/archive/pi-engine-swap.md §2; Wave A
 * 2026-09-26, owner Option A): a question tool call (quiz /
 * ask_user_question) that RESOLVED — its synthetic "question posed" result
 * is not an error — ends the run: the learner's answer arrives as the next
 * POST. A call that FAILED authoring validation (error result) must NOT
 * stop the run — the model retries within the same turn, exactly the old
 * InvalidToolInputError semantics.
 *
 * Question results also carry terminate: true (tool-execute's
 * questionResult), so single-question batches stop natively at the pi
 * loop's own batch check; this finishTurn hook (0.87.1 rename of
 * shouldStopAfterTurn) is the
 * belt-and-suspenders HALF for the mixed batch (a question + other calls
 * in one message) that terminate-only semantics would let run on — the
 * learner cannot answer while a turn is in flight (per-chat 409), so a
 * cleanly-posed question MUST always end the turn. Practice's problem pose
 * has the same wait-for-the-learner contract, including mixed output/problem
 * batches; failed poses must still retry. Prober's `probe_done` has the same
 * clean-stop contract: once `probe_done` concludes cleanly (`!isError` and
 * `details.ok !== false`), the turn ends immediately so the queued handoff
 * steer wakes the teacher without a redundant closing turn. A batch with
 * only refused or errored `probe_done` calls can still retry; any matching
 * clean result has already concluded the probe. maxTurns is gone
 * (owner ruling 2026-09-25: no maximum-agent-turns net on the teaching
 * turn).
 */
function makeQuestionStopper(kind: AgentKind) {
	return (context: {
		message: { content: Array<{ type: string; id?: string; name?: string }> };
		toolResults: Array<{ toolCallId: string; isError?: boolean; details?: unknown }>;
	}): boolean => {
		const questionCalled = new Set<string>();
		const probeDoneCalled = new Set<string>();
		for (const c of context.message.content) {
			if (c.type !== "toolCall" || c.name === undefined || c.id === undefined) continue;
			if ((QUESTION_TOOLS as readonly string[]).includes(c.name) || (kind === "practice" && c.name === PRACTICE_PROBLEM_TOOL)) {
				questionCalled.add(c.id);
			} else if (kind === "prober" && c.name === "probe_done") {
				probeDoneCalled.add(c.id);
			}
		}
		if (questionCalled.size === 0 && probeDoneCalled.size === 0) return false;
		const resultsById = new Map(context.toolResults.map((result) => [result.toolCallId, result]));
		const allQuestionsClean = questionCalled.size > 0 && [...questionCalled].every((id) => {
			const result = resultsById.get(id);
			return result !== undefined && !result.isError;
		});
		const anyProbeDoneClean = [...probeDoneCalled].some((id) => {
			const result = resultsById.get(id);
			return result !== undefined && !result.isError && (result.details as { ok?: unknown } | null | undefined)?.ok !== false;
		});
		return allQuestionsClean || anyProbeDoneClean;
	};
}

function isEmptyLengthResponse(message: AssistantMessage): boolean {
	if (message.stopReason !== "length") return false;
	return !message.content.some(
		(block) =>
			block.type === "toolCall" ||
			(block.type === "text" && block.text.trim().length > 0),
	);
}

function emptyLengthErrorMessage(model: Model<Api>): string {
	// The engine's model metadata is not necessarily the limit used by the
	// provider for this call (custom endpoint pins can change mid-run).
	const customGuidance = model.provider === CUSTOM_PROVIDER.id
		? " Check the model's maximum output in Settings → Providers → Custom endpoint."
		: "";
	return `The model hit an output limit before this response produced a reply. Lower the thinking level if supported.${customGuidance} If Retry isn't available, send a new message to continue.`;
}

function normalizeEmptyLengthResponse(message: AssistantMessage, model: Model<Api>): AssistantMessage {
	if (!isEmptyLengthResponse(message)) return message;
	return {
		...message,
		stopReason: "error",
		errorMessage: emptyLengthErrorMessage(model),
	};
}

/**
 * Guard foreground turns against silent empty length-truncated responses
 * (issue #642): when a model spends its entire output budget on thinking
 * (or emits no visible text and no tool calls) and stops with `length`,
 * surface it as a retryable provider error instead of ending the turn
 * silently. Partial visible text and truncated tool calls pass through
 * untouched (pi-agent-core handles truncated tool calls via error results).
 */
function guardEmptyLengthStream(streamFn: StreamFunction): StreamFunction {
	return (model, context, options) => {
		const source = streamFn(model, context, options);
		const output = createAssistantMessageEventStream();
		void (async () => {
			let terminal = false;
			try {
				for await (const event of source) {
					if (event.type === "done") {
						terminal = true;
						const normalized = normalizeEmptyLengthResponse(event.message, model);
						output.push(
							normalized === event.message
								? event
								: { type: "error", reason: "error", error: normalized },
						);
					} else {
						if (event.type === "error") terminal = true;
						output.push(event);
					}
				}
				if (!terminal) {
					const final = await source.result();
					output.end(normalizeEmptyLengthResponse(final, model));
					return;
				}
			} catch (err) {
				if (!terminal) {
					const reason = options?.signal?.aborted ? "aborted" : "error";
					output.push({
						type: "error",
						reason,
						error: {
							role: "assistant",
							api: model.api,
							provider: model.provider,
							model: model.id,
							content: [],
							usage: {
								input: 0,
								output: 0,
								cacheRead: 0,
								cacheWrite: 0,
								totalTokens: 0,
								cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
							},
							stopReason: reason,
							errorMessage: err instanceof Error ? err.message : String(err),
							timestamp: Date.now(),
						},
					});
				}
			} finally {
				output.end();
			}
		})();
		return output;
	};
}

const PDF_INLINE_CHARS = 2_000;

// Archive long raw reads once the answer has settled. Keep the original in
// the record and short lookups and page guides in the conversation. This
// projection stays stable across follow-ups (no moving cache boundary).
function earlierPdf(message: ToolResultMessage): ToolResultMessage {
	const read = message.details;
	if (message.isError || !isPdfAccess(read) || read.action === "info" ||
		!message.content.some(block => block.type === "text" && block.text.length > PDF_INLINE_CHARS)) return pdfResultForHistory(message);
	const { partial, deferred, missingVisual, noText } = read.coverage;
	const text = [
		`PDF ${read.sourceLabel || read.path.split(/[\\/]/).pop()} · edition ${read.edition} · ${read.action}`,
		read.action === "search" ? `hits on pages ${pdfPageRanges(read.pagesConsulted)}` : `pages ${pdfPageRanges(read.pagesRead)}`,
		partial.length && `partial text: ${pdfPageRanges(partial)}`,
		noText?.length && `no text: ${pdfPageRanges(noText)}`,
		deferred?.length && `images deferred: ${pdfPageRanges(deferred)}`,
		missingVisual.length && `images unavailable: ${pdfPageRanges(missingVisual)}`,
		"Earlier content omitted. Repeat pdf for the original.",
	].filter(Boolean).join(" · ");
	return { ...message, content: [{ type: "text", text }] };
}

// Pi exposes per-request limits but doesn't enforce them across tools.
// Reserve the non-PDF inputs and retain the newest complete batches.
function fitPdfInputs(messages: Message[], limit: number, delivered: WeakSet<object>) {
	const reads: { index: number; count: number }[] = [];
	const texts = new Set<string>();
	let slots = limit, pdfCount = 0;
	for (const [index, message] of messages.entries()) {
		if ((message.role !== "toolResult" && message.role !== "user") || typeof message.content === "string") continue;
		const count = message.content.filter(block => block.type === "image").length;
		if (message.role === "toolResult" && message.toolName === "pdf") {
			const body = message.content[0];
			if (body?.type === "text" && body.text.length > PDF_INLINE_CHARS && !message.isError && isPdfAccess(message.details)) {
				if (texts.has(body.text)) {
					const text = `[Identical PDF text already present above. Edition ${message.details.edition}, pages ${pdfPageRanges(message.details.pagesConsulted) || "guide"}.]`;
					messages[index] = { ...message, content: [{ type: "text", text }, ...message.content.slice(1)] };
				} else texts.add(body.text);
			}
			if (count) reads.push({ index, count });
			pdfCount += count;
		} else slots -= count;
	}
	// Keep the first copy in place for prompt caching. A crop or a higher
	// resolution may bring new information, so compare actual pixels.
	const seen = new Map<string, string>();
	for (const { index, count } of reads) {
		const result = messages[index]!;
		if (result.role !== "toolResult") continue;
		if (pdfCount > slots) {
			messages[index] = pdfResultForHistory(result);
			pdfCount -= count;
			continue;
		}
		const read = result.details;
		if (!isPdfAccess(read) || read.coverage.visual.length !== count) continue;
		delivered.add(read);
		const pages = read.coverage.visual;
		const images = result.content.filter(block => block.type === "image");
		const fresh = images.filter((image, i) => {
			const key = `${read.edition}:${pages[i]}`;
			if (seen.get(image.data) === key) return false;
			seen.set(image.data, key);
			return true;
		});
		if (fresh.length === count) continue;
		const attached = pages.filter((_, i) => fresh.includes(images[i]!));
		const text = `[Images attached here: ${attached.join(", ") || "none"}. The other listed images are identical to earlier images in this request.]`;
		messages[index] = { ...result, content: [...result.content.filter(block => block.type === "text"), { type: "text", text }, ...fresh] };
	}
	return slots;
}

function baseAgentOptions(kind: AgentKind, opts: AgentBuildOptions, tools: AgentTool<any, any>[], nodeExists?: (nodeId: string) => boolean,
	practice?: { gate: PracticeGate; graphNodes: PracticeToolContext["graphNodes"] }) {
	// Practice never reaches the role fallback (the handler ALWAYS injects
	// the session's conversation engine — practice rides the same
	// conversation-spec resolution as teaching); the cast keeps AgentKind
	// ("practice" is not a ModelRole) honest about that.
	const engine = opts.engine ?? piEngineFor(kind as "prober" | "teacher");
	const deliveredPdf = new WeakSet<object>();
	const imageLimit = engine.model.inputLimits?.images?.maxPerRequest ?? Infinity;
	let imageSlots = imageLimit;
	function takeImageSlots(wanted: number) {
		if (imageSlots < 0) return -1;
		const count = Math.min(imageSlots, wanted);
		imageSlots -= count;
		return count;
	}
	const stopper = makeQuestionStopper(kind);
	const narrationGuard = narrationGuardApplies(kind, engine.model, opts.tools !== undefined);
	const narrationHooks = narrationGuard ? makeNarrationGuard() : undefined;
	// Bind native read and preserve the kind/model-aware Claude output gate
	// before resolving additive plugins. Explicit registries remain caller-owned.
	const memory = !opts.isolated && opts.tools === undefined && opts.chatId && opts.toolToggles?.[QUERY_SESSIONS_TOOL] !== false
		? opts.sessionMemory : undefined;
	const nativeTools = tools.map(tool => {
		// Keep the background vision reader only for text-only conversations.
		let bound = tool;
		if (!opts.tools && tool.name === "pdf" && engine.model.input?.includes("image"))
			bound = withArgumentHeal(createLocalPdfTool(engine.model, !!opts.isolated, takeImageSlots));
		if (tool.name === "read" && tool.execute === readTool.execute)
			bound = { ...tool, execute: createReadTool(engine.model).execute as AgentTool<any>["execute"] };
		return !opts.isolated && !opts.tools && opts.sourceRefs ? bindSourcePaths(bound, opts.sourceRefs) : bound;
	});
	const builtinTools = [
		...nativeTools.filter(tool => !opts.isolated || ["quiz", "explain", "ask_user_question", "probe_done", "plan_init", "plan_position", "problem", "conclude", SUM_POINTS_TOOL].includes(tool.name)),
		...(opts.isolated && opts.chatId && opts.isolatedSourceStore
			? Object.values(isolatedSourceTools(Object.fromEntries(nativeTools.map(tool => [tool.name, tool])), opts.chatId, opts.isolatedSourceStore))
			: []),
		...(!opts.isolated && sendToUserApplies(kind, engine.model, opts.tools !== undefined)
			? [withArgumentHeal(sendToUserTool)]
			: []),
		...(memory ? [createQuerySessionsTool(memory.query), createGrepSessionsTool(memory.grep)] : []),
	];
	const basePrompt = composeInstructions(opts.ilm ? "ilm" : kind, opts.promptSwitches, !!memory,
		new Set(builtinTools.map(tool => tool.name)), opts.referenceMode);
	const prompt = [basePrompt];
	if (opts.teachGuidance && !opts.ilm) {
		if (kind === "prober") prompt.push(composeProbeGuidance(opts.teachGuidance));
		if (kind === "teacher") prompt.push(composeTeachGuidance(opts.teachGuidance));
	}
	if (kind === "practice" && opts.practiceHelp) prompt.push(composePracticeHelpGuidance());
	if (opts.revealedSolution) prompt.push("Learner explicitly requested the committed practice solution. Explain this solution fully:\n" + opts.revealedSolution);
	if (opts.personalSources && !opts.ilm) prompt.push(LEARNER_PRESENTATION_GUIDANCE, composeIlmSourceInstructions(opts.referenceMode));
	if (!opts.isolated && opts.subjectContext) prompt.push(opts.subjectContext);
	if (narrationGuard) prompt.push(SEND_TO_USER_DELIVERY_RULE);
	const contributions = !opts.isolated && opts.tools === undefined && opts.chatId && opts.pluginContributions
		? opts.pluginContributions({ chatId: opts.chatId, agent: kind }, [...CONVERSATION_TOOL_NAMES, ...builtinTools.map(tool => tool.name)])
		: undefined;
	const questionLedger = contributions?.questionTypes?.length && opts.chatId
		? new PluginQuestionLedger(contributions.questionTypes, opts.chatId, nodeExists) : undefined;
	const problemTools = kind === "practice" && practice && opts.chatId && !opts.practiceHelp
		? pluginProblemTools(contributions?.problemTypes ?? [], opts.chatId, practice.gate, practice.graphNodes) : [];
	// Never replace the builtin prompt or tools, or mutate an already-running Agent.
	if (contributions) prompt.push(...contributions.instructions);
	const reminder = [opts.orientation, (opts.ilm || opts.personalSources) && referenceReminder(opts.referenceMode)].filter(Boolean).join("\n\n");
	const systemPrompt = prompt.join("\n\n---\n\n");
	// Debug recorder (owner, 2026-10-04): raw provider events when
	// LH_PROVIDER_EVENTS=1 and the caller handed a chatId; undefined is
	// the normal no-observer path (tests, env-off).
	const providerEvents = opts.chatId ? providerEventObserver(opts.chatId, kind) : undefined;
	const seenInputs = new Set((opts.messages ?? []).map((m) => (m as { id?: string }).id).filter(Boolean));
	const nativeAcp = engine.model.provider === ANTIGRAVITY_PROVIDER;
	const pdfJob = builtinTools.some(tool => tool.name === "pdf" && !tool.parameters.properties?.action);
	const agent = createAppAgent({
		identity: APP_IDENTITY,
		sessionId: opts.chatId,
		initialState: {
			systemPrompt,
			model: engine.model,
			thinkingLevel: engine.level,
			tools: contributions ? [...builtinTools, ...contributions.tools, ...(questionLedger?.tools ?? []), ...problemTools] : builtinTools,
			messages: opts.messages ?? [],
		},
		streamFn: guardEmptyLengthStream(engine.streamFn),
		...(providerEvents ? { onProviderStreamEvent: providerEvents } : {}),
		// Both policies share the SDK hook: preserve delivered-prose tracking
		// and exact plugin occurrence binding rather than overwriting either.
		...(questionLedger || narrationHooks || pdfJob ? {
			...narrationHooks,
			beforeToolCall: async (context: import("@earendil-works/pi-agent-core").BeforeToolCallContext) => {
				// Only a background PDF job can leave its brief parked behind a question.
				const firstPdf = pdfJob && context.assistantMessage.content.find(block => block.type === "toolCall" && block.name === "pdf");
				if (firstPdf && firstPdf.type === "toolCall" && firstPdf.id !== context.toolCall.id) {
					return { block: true, reason: "Use the PDF brief first. Request another document separately if needed." };
				}
				const guarded = await narrationHooks?.beforeToolCall?.(context);
				if (guarded?.block) return guarded;
				questionLedger?.validatedCall(context);
				return undefined;
			},
		} : {}),
		// 0.87.1: shouldStopAfterTurn → finishTurn. Same call point (after
		// tool results attach, before turn_end) and `{ action: "end" }` still
		// exits BEFORE the steering poll — the parked-marker stranding our
		// Wave C registerLiveAgent-before-runPiTurn design depends on.
		// undefined preserves normal scheduling (the old boolean false).
		finishTurn: (turn) => (turn.toolResults.some(result => isPdfDispatch(result) || questionLedger?.isAcknowledgment(result) || (kind === "practice" && isPluginProblemPoseAcknowledgment(result))) || stopper(turn) ? { action: "end" } : undefined),
		// Wave C (2026-09-26, owner correction same day): markers handed to a
		// live run drain from pi's STEERING queue — the lesson loop is one
		// continuous teach→quiz→teach run, so delivery must inject at turn
		// boundaries INSIDE the run, not wait for it to stop (follow-ups).
		// "all" joins every handed marker at one boundary, matching the idle
		// wake's carry-everything semantics (the default "one-at-a-time"
		// would spend one teacher turn per marker).
		steeringMode: "all",
		// Wave B (owner-approved 2026-09-26): the model-facing conversion is
		// THE app seam — markers flatten to their canonical user text
		// (HANDOFF_TEXT / steer text, all single-sourced),
		// UI-only markers (plan-block) drop, the app's id fields strip, and
		// an abort's dangling question call gets its INTERRUPTED result. It
		// must never throw (pi's convertToLlm contract).
		// Invalidate obsolete PDF evidence on the wire only. Saved history and
		// the visible PDF cards retain their original contents and identifiers.
		convertToLlm: messages => {
			const answered = messages.findLastIndex(m => m.role === "assistant" && m.stopReason === "stop" && "id" in m);
			const projected = toLlmMessages(messages.map((message, index) => {
				const direct = message.role === "toolResult" && message.toolName === "pdf";
				if (!direct && !(message.role === "custom" && message.customType === "subagent-steer")) return message;
				const id = (message as { id?: string }).id;
				if (!id) return message; // Live tool results, including across steers.
				const path = opts.staleBriefs?.get(id);
				if (!path) {
					if (!direct) return message;
					return index < answered ? earlierPdf(message) : pdfResultForHistory(message);
				}
				const text = `PDF edition changed or could not be verified: ${path}. This result and earlier answers are unverified. Check the current file with pdf if available. Otherwise flag the missing source.`;
				return message.role === "custom" ? { ...message, content: text } : { ...message, content: [{ type: "text" as const, text }] };
			}));
			const slots = fitPdfInputs(projected, imageLimit, deliveredPdf);
			imageSlots = slots > 0 ? slots : -1;
			// Only the current request gets the cue. Never mutate the saved conversation.
			const user = reminder && projected.findLast(message => message.role === "user");
			if (user) {
				const content = typeof user.content === "string" ? [{ type: "text" as const, text: user.content }] : user.content;
				projected[projected.indexOf(user)] = { ...user, content: [...content, { type: "text", text: "\n\n" + reminder }] };
			}
			return projected;
		},
		...(opts.contextUpdates ? { prepareNextTurnWithContext: ({ context }: { context: { messages: AgentMessage[] } }) => {
			const messages = opts.contextUpdates!(context.messages);
			return messages.length ? { messages } : undefined;
		} } : {}),
		prepareRequest: (request) => {
			if (opts.callPurpose) {
				let learner = false, automatic = false;
				const messages = request.context.messages;
				for (const message of messages) {
					const id = (message as { id?: string }).id;
					const cause = nativeInputCause(message, messages.slice(0, messages.indexOf(message)));
					if (cause === "neutral") continue;
					if (id && seenInputs.has(id)) continue;
					if (id) seenInputs.add(id);
					if (cause === "learner" && id) learner = true;
					else automatic = true; // missing/unrecognized identity never grants foreground
				}
				if (automatic) opts.callPurpose.background = true;
				else if (learner) opts.callPurpose.background = false;
			}
			opts.requestCycle?.prepare(request);
			try { opts.validateContext?.(request.context.messages); }
			catch (error) {
				opts.requestCycle?.rejectLocalRequest();
				throw error;
			}
		},
	}, {
		chatId: opts.chatId, onUsage: opts.onUsage, runAcp: opts.runAcp, ...opts.acpResume,
		// Main tutoring/practice turns must actually reply or call a LearnHarness
		// tool. Background and worker adapters have independent completion rules.
		requireVisibleReply: nativeAcp && !!opts.chatId,
		onPromptDispatched: opts.onNativePromptDispatched,
		promptReminder: reminder,
		...(questionLedger ? {
			annotatedQuestionToolNames: questionLedger.tools.map(tool => tool.name),
			attestAnnotatedQuestionAck: (assistant, call, result) => questionLedger.attestNativeAck(assistant, call, result),
		} : {}),
		normalizeAssistant: (message) => normalizeEmptyLengthResponse(message, engine.model),
	});
	questionLedger?.bind(agent);
	// A late image steer can take a reserved slot, or a terminal tool can
	// prevent dispatch. Don't record an unseen rendering as visual evidence.
	if (!nativeAcp) agent.subscribe(event => {
		if (event.type !== "agent_end") return;
		for (const m of event.messages) {
			if (m.role !== "toolResult" || m.toolName !== "pdf" || "id" in m || !isPdfAccess(m.details) || deliveredPdf.has(m.details)) continue;
			const { coverage } = m.details;
			if (!coverage.visual.length) continue;
			const deferred = [...coverage.visual, ...coverage.deferred ?? []];
			m.details = { ...m.details, pagesRead: coverage.text, pagesConsulted: coverage.text,
				coverage: { ...coverage, visual: [], cropped: [], deferred } };
		}
	});
	// ACP reports aggregate prompt usage after streamed tool-call snapshots
	// have settled; its dedicated callback, not each snapshot, owns billing.
	if (opts.onUsage && !nativeAcp) {
		agent.subscribe((event: AgentEvent) => {
			if (event.type === "message_end" && event.message.role === "assistant" && "usage" in event.message) {
				// A cancelled call is not a billed step (partial/estimated
				// usage on an aborted message is not money spent).
				if (event.message.stopReason === "aborted" || !usageWasAdmitted(event.message.usage) || (opts.requestCycle && !opts.requestCycle.acceptsUsage(event.message))) return;
				opts.onUsage!(event.message.usage);
			}
		});
	}
	return agent;
}

/**
 * The PROBER (agent A): the quizzing tool (quiz, or explain under free
 * recall — no nodeId either way) + ask + probe_done, lean on
 * probing doctrine. Its whole job is bracketing the learner's edge and
 * concluding with the assessment (probe_done) — which also queues the
 * handoff wake (see tools/probe.ts) and is the transcript seam the
 * handler keys teacher construction on.
 */
export function createProberAgent(ctx: ProberToolContext, opts: AgentBuildOptions = {}) {
	return baseAgentOptions("prober", opts, Object.values(createProberTools(ctx, opts.toolToggles)));
}

/**
 * The TEACHER (agent B): enters at planning (the probe is already
 * concluded — its assessment is in the transcript), owns plan_init and the
 * full toolset (teach questions with validated nodeId, the map, research,
 * demos).
 */
export function createTeacherAgent(
	// Optional so tests can construct a bare mock-driven agent (no storage
	// wiring): without ctx the tools fall back to the validation-free
	// question set. The handler ALWAYS passes ctx (the composition root).
	ctx?: TeacherToolContext,
	opts: AgentBuildOptions = {},
) {
	const tools = opts.tools ?? (ctx ? {
		...createTeacherTools(ctx, opts.toolToggles),
		...(opts.teachGuidance ? { plan_position: planPositionTool(ctx) } : {}),
	} : bareQuestionTools());
	return baseAgentOptions("teacher", opts, Object.values(tools), ctx
		? nodeId => ctx.chatStore.getChat(ctx.chatId)?.tree?.nodes.some(node => node.id === nodeId) ?? false
		: undefined);
}

/** The bare teach question set (tests, bare agents): quiz with the shared
 *  authoring refinement (quizInputProblems, run in execute — returns an
 *  invalidInputResult isError result the model retries on, pi 1.0
 *  convention) but NO per-session nodeId check (no record to read),
 *  plus ask. */
export function bareQuestionTools(): Record<string, AgentTool<any>> {
	// A typed const (not an inline literal): the specific AgentTool typing
	// gives execute its precise Static input; heterogeneous records take
	// AgentTool<any>, whose loose Static would smudge it to unknown.
	const quiz: AgentTool<typeof quizInputObject> = {
		name: "quiz",
		label: "quiz",
		description: "Ask the learner a graded question.",
		parameters: quizInputObject,
		executionMode: "sequential",
		execute: async (_toolCallId, input) => {
			const problems = quizInputProblems(input);
			if (problems.length > 0) return invalidInputResult("quiz", problems);
			return questionResult();
		},
	};
	// healToolRecord (owner, 2026-10-09 — the whitehead generalization):
	// the bare quiz carried NO prepareArguments at all — not even the
	// options-unwrap; now it gets the full standard heal like every tool.
	return healToolRecord({
		quiz,
		ask_user_question: askUserQuestionTool,
	});
}

/**
 * The PRACTITIONER (practice sessions, owner design 2026-10-04): built
 * from turn 1 of a kind:"practice" session — no prober→teacher split,
 * no plan tools, no question tools. Its registry is problem + conclude
 * alongside file, image-display, background jobs and gated graph-reader tools
 * (tools/practice.ts); the doctrine prompt (prompts/practice/) carries the
 * method. A successful problem pose ends
 * the run, natively for a problem-only batch and via the shared stop hook
 * for a mixed batch (including caller-injected legacy output tools).
 * Practice uses ordinary final prose, not the explicit output tool.
 */
export function createPracticeAgent(ctx: PracticeToolContext, opts: AgentBuildOptions = {}) {
	// Explicit test registries bypass all builtin construction and contributions.
	if (opts.tools !== undefined) return baseAgentOptions("practice", opts, Object.values(opts.tools));
	const gate = createPracticeGate(ctx);
	const tools = Object.values(practiceTools({ ...ctx, toolToggles: opts.toolToggles }, gate))
		.filter(tool => !opts.practiceHelp || (tool.name !== "problem" && tool.name !== "conclude"));
	return baseAgentOptions("practice", opts, tools, undefined, { gate, graphNodes: ctx.graphNodes });
}

/** Direct tutor using native document, graph and background tools. */
export function createIlmAgent(ctx: TeacherToolContext & { graph?: GraphToolContext }, opts: AgentBuildOptions = {}) {
	const tools = createTeacherTools(ctx, opts.toolToggles);
	const allowed = new Set(["read", "ls", "find", "grep", "show_image", "research", "pdf", "demo", "visual", SUM_POINTS_TOOL]);
	const graph = ctx.graph ? healToolRecord(filterEnabledTools(proberGraphTools(ctx.graph), opts.toolToggles)) : {};
	return baseAgentOptions("teacher", { ...opts, ilm: true }, [
		...Object.values(tools).filter(tool => allowed.has(tool.name)),
		...Object.values(graph),
	]);
}

export type ProberAgent = ReturnType<typeof createProberAgent>;
export type TeacherAgent = ReturnType<typeof createTeacherAgent>;
export type PracticeAgent = ReturnType<typeof createPracticeAgent>;
export type TeachingAgent = ProberAgent | TeacherAgent | PracticeAgent;

