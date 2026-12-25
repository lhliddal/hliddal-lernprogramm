import { learnerProse } from "./composer-tokens.ts";
import type { TextContent, ToolCall } from "@earendil-works/pi-ai";
import { activeProblemCallOf, activeProblemOf, pendingQuestionOf, nativePoseErrorSource, pendingPluginQuestionOf, pendingProblemDismissalOf, SEND_TO_USER_TOOL, sendToUserText, type LhMessage } from "./native-messages.ts";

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
  /** Link a correction outside Practice to the exact paused problem. */
  group?: string;
}
export type OwnershipMap = Record<string, MessageOwnership>;

/** Match explicit output to its own delivery receipt. Providers can reuse a
 * call ID in a later batch, so never authorize by ID alone across a chat. */
export function deliveredText(messages: readonly LhMessage[]) {
  const delivered = new Map<ToolCall, TextContent>();
  const pending = new Map<string, ToolCall | undefined>();
  for (const message of messages) {
    if (message.role === "assistant") {
      pending.clear();
      if (message.stopReason === "aborted" || message.stopReason === "error") continue;
      for (const part of message.content) {
        if (part.type === "toolCall" && part.name === SEND_TO_USER_TOOL && !part.argumentsError)
          pending.set(part.id, pending.has(part.id) ? undefined : part);
      }
    } else if (message.role === "toolResult" && message.toolName === SEND_TO_USER_TOOL) {
      const call = pending.get(message.toolCallId);
      pending.delete(message.toolCallId);
      const text = sendToUserText(call);
      if (call && text && message.isError === false) delivered.set(call, { type: "text", text });
    }
  }
  return delivered;
}

interface LearningRequest {
  mode?: LearningMode;
  help?: "entry" | "hint" | "correct" | "reveal";
  resume?: "card" | "auto";
  candidate?: string;
}

const resumesCard = /^(?:bitte )?lernkarte fortsetzen[.!]?$/;

function groupedAssignment(value: string): boolean {
  return /^(?:bitte\s+)?(?:löse|loese|bearbeite|korrigiere)\b/.test(value) &&
    /\b(?:in gruppen|gruppenweise|abschnittsweise|zuerst abschnitt|erst abschnitt)\b/.test(value);
}

/** One reading of the learner's words controls both routing and help.
 * A model suggestion can only fill in a mode, never a card action. */
export function learningRequest(text: string): LearningRequest {
  const value = learnerProse(text).toLocaleLowerCase("de-CH");
  if (!value) return {};
  if (resumesCard.test(value)) return { resume: "card" };
  if (/^(?:bitte )?(?:weiter|fortsetzen|fortfahren)[.!]?$/.test(value)) return { resume: "auto" };
  if (/^(?:bitte )?(?:die )?nächste gruppe[.!]?$/.test(value)) return { mode: "ilm" };
  // Line breaks separate a TWF or a printed «Hinweis» from the task text.
  const lines = text.split("\n").map(learnerProse).filter(Boolean).join("\n").toLocaleLowerCase("de-CH")
    .replace(/«[^»]*»|„[^“]*“|“[^”]*”|"[^"]*"|`[^`]*`/g, " ")
    .trim();
  const prose = lines.replace(/\s+/g, " ");
  if (/^(?:bitte\s+)?(?:wo\s+(?:anfangen|soll\s+ich\s+anfangen|fange\s+ich\s+an)|wie\s+fange\s+ich\s+an)\s*[?!.]?$/.test(value)) return { help: "entry" };
  // A separate TWF or tip request at the end limits the question before it.
  // Inside the sentence it is the topic, as in «Was bedeutet TWF?».
  const closing = /[,;.!?\n(]\s*(?:bitte\s+)?(?:nur\s+)?(?:ein(?:en)?\s+)?(?:kleine[nr]?\s+)?(?:twf|tipp|hinweis)(?:\s+bitte)?[\s?!.)]*$/.test(lines);
  if (!closing && (/^(?:bitte\s+)?(?:warum|wieso|weshalb|was\s+(?:bedeutet|ist|sind)|wie\s+(?:funktioniert|funktionieren|löse|loese|geht|berechnet)|kannst\s+du\s+erklären)\b/.test(value) ||
      /^(?:stimmt\s+das\s+so|ist\s+das\s+richtig)\s*,?\s*(?:dass|wenn|weil|bei|für|bei\s+der)\b/.test(value))) return { mode: "ilm" };
  const twfQuestion = /^(?:(?:ich (?:habe?|verstehe?) |kannst du mir ).*\btwf\b (?:nicht(?: verstanden)?|erklären)|(?:bitte )?erkl(?:är|aer)e? (?:mir )?twf)[?.!]*$/.test(prose);
  if (twfQuestion) return { mode: "ilm" };
  // «TWF war gut» looks back. A line break after TWF starts the learner's text.
  const twf = /\btwf\b/.test(lines) && !/\b(?:kein(?:en)?|ohne|nicht|kein\s+auftrag\s+für|danke\s+für(?:s|\s+das))\s+twf\b|\btwf (?:war|hat) (?!das\b|mein)/.test(lines);
  const check = /^(?:bitte\s+)?(?:stimmt das so|ist das richtig|pr(?:ü|ue)fe meinen (?:weg|versuch))\s*(?:[?!.;,]|$)/.test(prose) ||
    /\bstimmt das so\s*[?!.]*$/.test(prose) ||
    // A task may ask this about someone else's claim.
    (/\bist das richtig\s*[?!.]*$/.test(prose) && !/\bbehauptet\b/.test(prose));
  // Printed tasks label their own hints: «Hinweis: …», «Hinweis zu b) …», a
  // heading line or «Hinweis beachten». Nobody asks for one in that sentence.
  const printedHint = /(?<!\b(?:mir|ich|du|es|nur)\b[^.;:!?\n]*)\b(?:tipp|hinweis)(?:(?:\s+\d+|\s+zu[^.,;:!?\n]*)?\s*[:–]|(?<=(?:^|\n)\w+)(?:\n|\.\s)|(?<!\bein(?:en)?\s+(?:kleinen?\s+)?\w+)\s+zu[rm]?\s+\w+\)\s+(?!bitte|und|oder)|\s+(?:auf|finde[nt]|(?:bitte\s+)?beachten)\b)/g;
  const hint = /^(?:bitte\s+)?nicht\s+(?:lösen|loesen)\b/.test(prose) ||
    /(?:^|[,;.!?\n]\s*|\b(?:nur|ein(?:en)?|mir|du)\s+)(?:kleine[nr]?\s+)?(?:tipp|hinweis)\b/.test(lines.replace(printedHint, " "));
  if (closing || twf || check || hint) return { help: "hint" };
  if (/^(?:bitte\s+)?(?:korrigiere|beurteile|bewerte)\s+(?:jetzt\s+)?(?:(?:meinen|meine|den|die)\s+(?:ganzen?\s+)?(?:lösungsweg|loesungsweg|versuch|prüfung|pruefung|aufgabe|lösung|loesung)|bis\s+\S+)/.test(prose)) return { help: "correct", mode: "ilm" };
  // Removing an attachment must never authorise revealing a paused exercise.
  const original = text.trim().toLocaleLowerCase("de-CH");
  if (/^(?:bitte\s+)?l(?:ö|oe)se\s+(?:(?:die\s+)?(?:aufgabe|übung|uebung)\s+)?(?:vollständig|vollstaendig|komplett|ganz)(?:\s+auf)?[.!]?\s*$/.test(original) ||
      /^(?:bitte\s+)?(?:zeige|gib)\s+(?:mir\s+)?(?:die\s+)?(?:vollständige|vollstaendige)\s+lösung[.!]?\s*$/.test(original)) return { help: "reveal" };
  if (groupedAssignment(prose)) return { mode: "ilm" };
  if (/^(?:bitte\s+)?(?:bringe?\s+mir\b|lehre\s+mich\b|teach\s+me\b|(?:kannst|könntest)\s+du\s+mir\b.*\bbeibringen\b)/.test(value)) return { mode: "teach" };
  if (/^(?:bitte\s+)?(?:(?:gib|stelle?)\s+mir\s+(?:bitte\s+)?(?:eine?\s+)?[\p{L}-]*(?:aufgaben?|(?:ü|ue)bung(?:en)?)\b|(?:die\s+)?n(?:ä|ae)chste\s+aufgabe)/u.test(value)) return { mode: "practice" };
  if (/\btwf\b/.test(prose)) return { mode: "ilm" };
  if (/^(?:bitte\s+)?(?:löse|loese|erkläre?|erklaere?|beurteile|bewerte)\b/.test(value) ||
      /^(?:was|welche|wo)\b.*\bzsf\b.*\b(?:verbessern|fehlt|auffällig|ändern)\b/.test(value)) return { mode: "ilm" };

  // The advisory request excludes composer paths, citations and examples.
  if (prose.length <= 500 && /\s/.test(prose) &&
      /(?:lern|(?:ü|ue)b(?:ung|e\b|en\b|st\b)|train|aufgab|lektion|beibring|erklär|erklaer|verständnis|versteh|abfrag|\bteste|quiz|schwäch|korrigier|prüf|practice|teach|explain|exercise|lesson|study)/u.test(prose)) return { candidate: prose };
  return {};
}

export function learnerText(message: LhMessage & { role: "user" }): string {
  return typeof message.content === "string" ? message.content :
    message.content.filter(part => part.type === "text").map(part => part.text).join(" ");
}

/** Retry and background results continue the current request. Only the
 * learner's last submission in this flow, or on this Practice card, can set
 * its help limit. */
export function latestHelpOf(messages: readonly LhMessage[], ownership: OwnershipMap, owner: LearningMode, poseId?: string): LearningRequest["help"] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.id === poseId) break;
    if (ownership[message.id]?.owner !== owner) continue;
    let text: string | undefined;
    if (message.role === "user") text = learnerText(message);
    else if (message.role === "custom" && message.customType === "practice-thinking")
      text = (message.details as { text?: string } | undefined)?.text;
    else continue;
    return learningRequest(text ?? "").help;
  }
}

/** Read the most recent continuation from the saved turn owners. Explicit
 * card returns are ILM markers so they never split a native tool batch. */
export function continuationFlow(messages: readonly LhMessage[], ownership: OwnershipMap): LearningMode | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "custom" && message.customType === "compaction") continue;
    const owner = ownership[message.id]?.owner;
    if (owner === "teach" || owner === "practice") return owner;
    if (owner === "ilm" && message.role === "user") {
      const value = learnerProse(learnerText(message)).toLocaleLowerCase("de-CH");
      if (resumesCard.test(value)) return;
      if (groupedAssignment(value)) return "ilm";
    }
  }
}

/** Native occurrences already identify their message, even when a provider
 * reuses a tool id. Share the same pending actions with the UI and server. */
export function pendingActions(messages: readonly LhMessage[], ownership: OwnershipMap, legacy: LearningMode) {
  const teach = projectFlowMessages(messages, ownership, "teach", legacy);
  const practice = projectFlowMessages(messages, ownership, "practice", legacy);
  const openTeach = pendingQuestionOf(teach) ?? pendingPluginQuestionOf(teach)?.occurrence;
  const openPractice = activeProblemCallOf(practice);
  const practiceAction = openPractice?.occurrence ?? pendingPluginQuestionOf(practice)?.occurrence;
  const latest = messages.findLast(m => m.id === openTeach?.messageId || m.id === practiceAction?.messageId);
  const pending: LearningMode | undefined = latest && (latest.id === openTeach?.messageId ? "teach" : "practice");
  return { pending, openPractice, openTeach };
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
  // Keep native call/result batches adjacent. A side exchange during an
  // open question becomes context just before its resolved pair, so the
  // answer stays last for continuation. The saved chronology is unchanged.
  const ownerOf = (message: LhMessage) => {
    const source = nativePoseErrorSource(message);
    return ownership[source ?? message.id]?.owner ?? legacy;
  };
  const projected: LhMessage[] = [];
  const delivered = deliveredText(messages);
  const outstanding = new Set<string>();
  const deferred: LhMessage[] = [];
  let batchStart = 0;
  messages.forEach(message => {
    const entry = ownership[message.id];
    // An unowned summary may have been produced from the entire visible
    // transcript. It cannot safely establish context for a hybrid flow.
    if (message.role === "custom" && message.customType === "compaction" && !entry) return;
    const owner = ownerOf(message);
    // Map picks are a session-level creation marker, shared across modes.
    if (owner === mode || (message.role === "custom" && message.customType === "graph-context")) {
      if (message.role === "assistant") {
        outstanding.clear();
        deferred.length = 0;
        batchStart = projected.length;
        if (message.stopReason !== "aborted" && message.stopReason !== "error") {
          for (const part of message.content) if (part.type === "toolCall") outstanding.add(part.id);
        }
      } else if (message.role === "toolResult" && outstanding.delete(message.toolCallId) && !outstanding.size && deferred.length) {
        projected.splice(batchStart, 0, ...deferred);
        deferred.length = 0;
      }
      projected.push(message);
      return;
    }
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
    if (!shared && entry?.shareable && message.role === "user") shared = message;
    if (!shared && message.role === "assistant" && owner !== "practice" && entry?.shareable !== false) {
      // Older records mark only plain text shareable. A successful explicit
      // delivery proves that particular block was public, not its siblings.
      const content = message.content.flatMap<TextContent>(part =>
        part.type === "toolCall" ? delivered.get(part) ?? [] : part.type === "text" && entry?.shareable ? [part] : []);
      if (content.length) shared = { ...message, stopReason: "stop", content };
    }
    if (!shared) return;
    if (outstanding.size) deferred.push(shared);
    else projected.push(shared);
  });
  return projected;
}
