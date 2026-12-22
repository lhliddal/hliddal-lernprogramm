import { learnerProse } from "./composer-tokens.ts";
import { activeProblemOf, danglingQuestionOf, nativePoseErrorSource, pendingPluginQuestionOf, pendingProblemDismissalOf, type LhMessage } from "./native-messages.ts";

export type LearningMode = "ilm" | "teach" | "practice";
export type ModeSelection = "auto" | LearningMode;
export interface FlowState {
  selection: ModeSelection;
  active: LearningMode;
}
export interface MessageOwnership {
  /** Stable native message id. Missing entries belong to the legacy flow. */
  owner: LearningMode;
  /** Only explicitly safe messages may enter another agent's context. */
  shareable?: boolean;
  /** Tool calls and their results must share this group. */
  group?: string;
}
export type OwnershipMap = Record<string, MessageOwnership>;

/** Interpret the requested scope in learner prose. Quoted examples and code
 * do not authorize a hint or reveal. A theory question remains a question. */
export function helpIntent(text: string): "entry" | "hint" | "correct" | "reveal" | undefined {
  const value = learnerProse(text).toLocaleLowerCase("de-CH")
    .replace(/«[^»]*»|„[^“]*“|“[^”]*”|"[^"]*"|`[^`]*`/g, " ")
    .trim();
  if (!value) return undefined;
  if (/^(?:bitte\s+)?(?:wo\s+(?:anfangen|soll\s+ich\s+anfangen|fange\s+ich\s+an)|wie\s+fange\s+ich\s+an)\s*[?!.]?$/.test(value)) return "entry";
  if (/^(?:bitte\s+)?(?:warum|wieso|weshalb|was\s+(?:bedeutet|ist|sind)|wie\s+(?:funktioniert|funktionieren|löse|loese|geht|berechnet)|kannst\s+du\s+erklären)\b/.test(value) ||
      /^(?:stimmt\s+das\s+so|ist\s+das\s+richtig)\s*,?\s*(?:dass|wenn|weil|bei|für|bei\s+der)\b/.test(value)) return undefined;
  const twf = /\btwf\b/.test(value) && !/\b(?:kein(?:en)?|ohne|nicht|kein\s+auftrag\s+für)\s+twf\b/.test(value);
  const check = /^(?:bitte\s+)?(?:stimmt\s+das\s+so|ist\s+das\s+richtig|prüfe\s+meinen\s+(?:weg|versuch)|pruefe\s+meinen\s+(?:weg|versuch))\s*(?:[?!.;,]|$)/.test(value);
  const hint = /^(?:bitte\s+)?nicht\s+(?:lösen|loesen)\b/.test(value) ||
    /(?:^|[,;.!]\s*|\b(?:nur|einen|ein|einen\s+kleinen)\s+)(?:tipp|hinweis)\b/.test(value) ||
    /^(?:bitte\s+)?(?:gib|hast)\s+(?:mir|du)\s+(?:bitte\s+)?(?:nur\s+)?(?:ein(?:en)?\s+)?(?:tipp|hinweis)\b/.test(value);
  if (twf || check || hint) return "hint";
  if (/^(?:bitte\s+)?(?:korrigiere|beurteile|bewerte)\s+(?:jetzt\s+)?(?:(?:meinen|meine|den|die)\s+(?:ganzen?\s+)?(?:lösungsweg|loesungsweg|versuch|prüfung|pruefung|aufgabe|lösung|loesung)|bis\s+\S+)/.test(value)) return "correct";
  // Removing an attachment must never authorise revealing a paused exercise.
  const original = text.trim().toLocaleLowerCase("de-CH");
  if (/^(?:bitte\s+)?(?:löse|loese|löse\s+die|loese\s+die)\s+(?:(?:die\s+)?(?:aufgabe|übung|uebung)\s+)?(?:vollständig|vollstaendig|komplett|ganz)(?:\s+auf)?[.!]?\s*$/.test(original) ||
      /^(?:bitte\s+)?(?:zeige|gib)\s+(?:mir\s+)?(?:die\s+)?(?:vollständige|vollstaendige)\s+lösung[.!]?\s*$/.test(original)) return "reveal";
  return undefined;
}

/** Interpret explicit conversational requests from learner text only. Dock
 * submissions have their own authority and must never be inferred from text. */
export function learningRequest(text: string): "teach" | "practice" | "ilm" | "resume" | "reveal" | "twf" | undefined {
  const value = learnerProse(text).toLocaleLowerCase("de-CH");
  if (/^(?:bitte\s+)?(?:weiter|fortsetzen|fortfahren|lernkarte fortsetzen)[.!]?\s*$/.test(value)) return "resume";
  if (/^(?:bitte\s+)?(?:die\s+)?nächste\s+gruppe[.!]?\s*$/.test(value)) return "ilm";
  const scope = helpIntent(text);
  if (scope === "reveal") return "reveal";
  if (scope === "hint" || scope === "entry") return "twf";
  if (scope === "correct") return "ilm";
  if (groupedRequest(value)) return "ilm";
  if (/^(?:bitte\s+)?(?:bringe?\s+mir\b|lehre\s+mich\b|teach\s+me\b|(?:kannst|könntest)\s+du\s+mir\b.*\bbeibringen\b)/.test(value)) return "teach";
  if (/^(?:bitte\s+)?(?:(?:gib|stelle?)\s+mir\b.*(?:aufgabe|übung|uebung)|(?:die\s+)?nächste\s+aufgabe|(?:die\s+)?naechste\s+aufgabe)/.test(value)) return "practice";
  if (/^(?:bitte\s+)?(?:löse|loese|erkläre|erklaere|beurteile|bewerte)\b/.test(value) ||
      /^(?:was|welche|wo)\b.*\bzsf\b.*\b(?:verbessern|fehlt|auffällig|ändern)\b/.test(value)) return "ilm";
  if (/^(?:warum|wieso|weshalb|was\s+(?:bedeutet|ist|sind)|wie\s+(?:funktioniert|funktionieren|löse|loese|geht|berechnet)|kannst\s+du\s+erklären)\b/.test(value)) return "ilm";
  return undefined;
}

/** An explicit grouped assignment can be resumed from the visible dialogue. */
export function isGroupedAssignment(text: string): boolean {
  return groupedRequest(learnerProse(text).toLocaleLowerCase("de-CH"));
}

function groupedRequest(prose: string): boolean {
  const value = prose.replace(/«[^»]*»|„[^“]*“|“[^”]*”|"[^"]*"|`[^`]*`/g, " ");
  return /^(?:bitte\s+)?(?:löse|loese|bearbeite|korrigiere)\b/.test(value) &&
    /\b(?:in gruppen|gruppenweise|abschnittsweise|zuerst abschnitt|erst abschnitt)\b/.test(value);
}

/** The most recent still-open native action is the return target. */
export function pendingFlow(messages: readonly LhMessage[], ownership: OwnershipMap, legacy: LearningMode): LearningMode | undefined {
  const candidates = (["teach", "practice"] as const).flatMap(owner => {
    const projected = projectFlowMessages(messages, ownership, owner, legacy);
    const pluginQuestion = pendingPluginQuestionOf(projected);
    const pending = (owner === "teach" ? danglingQuestionOf(projected) : activeProblemOf(projected)) ??
      (pluginQuestion ? { toolCallId: pluginQuestion.occurrence.toolCallId } : null);
    if (!pending) return [];
    const index = messages.findIndex(message => message.role === "assistant" &&
      message.content.some(part => part.type === "toolCall" && part.id === pending.toolCallId));
    return [{ owner, index }];
  });
  return candidates.sort((a, b) => b.index - a.index)[0]?.owner;
}

/** A concluded practice attempt may be followed by the native Next action,
 * including after an explicit solution was shown by ILM. */
export function practiceCanAdvance(messages: readonly LhMessage[], { active, selection }: FlowState): boolean {
  if (active !== "practice" && !(active === "ilm" && (selection === "auto" || selection === "practice"))) return false;
  return !activeProblemOf(messages) && (!!pendingProblemDismissalOf(messages) || messages.some(message =>
    message.role === "toolResult" && message.toolName === "conclude" && !message.isError));
}

/** Only Auto infers a new mode from ordinary prose. Card actions and
 * explicit, turn-scoped help requests are handled by their own protocol. */
export function resolveMode(selection: ModeSelection, active: LearningMode, suggested?: LearningMode): LearningMode {
  return selection === "auto" ? suggested ?? active : selection;
}

/** Preserve native tool groups. Foreign tool calls and results stay private.
 * Project visible practice work and side questions, plus prose explicitly
 * marked shareable by the server. */
export function projectFlowMessages(
  messages: readonly LhMessage[], ownership: OwnershipMap, mode: LearningMode, legacy: LearningMode,
): LhMessage[] {
  // Keep native call/result batches adjacent even when a foreign flow ran
  // between the pose and its answer. Foreign prose inside a batch is omitted.
  const ownerOf = (message: LhMessage) => {
    const source = nativePoseErrorSource(message);
    return ownership[source ?? message.id]?.owner ?? legacy;
  };
  const owned = messages.filter(message => ownerOf(message) === mode);
  const pending = danglingQuestionOf(owned);
  const pendingIndex = pending ? messages.findIndex(message => message.role === "assistant" &&
    message.content.some(part => part.type === "toolCall" && part.id === pending.toolCallId)) : -1;
  const callIndices = new Map<string, number>();
  const resultIndices = new Map<string, number>();
  messages.forEach((message, index) => {
    if (ownerOf(message) !== mode) return;
    if (message.role === "assistant") for (const part of message.content) {
      if (part.type === "toolCall") callIndices.set(part.id, index);
    }
    if (message.role === "toolResult") resultIndices.set(message.toolCallId, index);
  });
  const spans = [...callIndices].map(([id, start]) => [start, resultIndices.get(id) ?? messages.length] as const);
  const projected: LhMessage[] = [];
  const deferred = new Map<number, LhMessage[]>();
  messages.forEach((message, index) => {
    const entry = ownership[message.id];
    // An unowned summary may have been produced from the entire visible
    // transcript. It cannot safely establish context for a hybrid flow.
    if (message.role === "custom" && message.customType === "compaction" && !entry) return;
    const owner = ownerOf(message);
    // Map picks are a session-level creation marker, shared across modes.
    if (owner === mode || (message.role === "custom" && message.customType === "graph-context")) {
      const waiting = deferred.get(index);
      if (waiting) projected.push(...waiting);
      projected.push(message);
      return;
    }
    if (pendingIndex >= 0 && index > pendingIndex) return;
    // A practice statement and the learner's own work are public parts of
    // the lesson. Project only those fields, never the committed solution,
    // tool results, or the native practice protocol into another flow.
    let shared: LhMessage | undefined;
    if (owner === "practice" && mode !== "practice" && message.role === "assistant") {
      const statement = message.content.find(part => part.type === "toolCall" && part.name === "problem");
      const value = statement?.type === "toolCall" ? (statement.arguments as { statement?: unknown })?.statement : undefined;
      if (typeof value === "string") shared = { ...message, stopReason: "stop", content: [{ type: "text", text: value }] };
    }
    if (owner === "practice" && mode !== "practice" && message.role === "custom" && message.customType === "practice-thinking")
      shared = message;
    if (owner === "practice" && mode !== "practice" && message.role === "user")
      shared = message;
    // Recorded side conversations are visible dialogue shared by the chat.
    // The delivery-only marker never needs to enter another model context.
    if (message.role === "custom" && message.customType === "side-question") shared = message;
    if (!shared && entry?.shareable) {
      if (message.role === "user") shared = message;
      if (message.role === "assistant") {
        const content = message.content.filter(part => part.type === "text");
        if (content.length) shared = { ...message, stopReason: "stop", content };
      }
    }
    if (!shared) return;
    const span = spans.find(([start, end]) => index > start && index < end);
    if (span) {
      if (span[1] < messages.length) deferred.set(span[0], [...(deferred.get(span[0]) ?? []), shared]);
      return;
    }
    projected.push(shared);
  });
  return projected;
}

/** Reject answers to an occurrence owned by a different active flow. */
export function ownsOccurrence(active: LearningMode, owner: LearningMode, actual: string, requested: string): boolean {
  return active === owner && actual === requested;
}
