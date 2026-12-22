import type { ChatKind, HybridSettings } from "./contracts/chat.ts";
import type { LhMessage } from "./native-messages.ts";
import { projectFlowMessages, type LearningMode } from "./ilm-routing.ts";

export const DEFAULT_HYBRID: HybridSettings = {
  selection: "auto", diagnosis: "active", checks: "adaptive",
};

export function activeLearningMode(hybrid: Pick<HybridSettings, "active" | "selection"> | undefined, kind?: ChatKind): LearningMode {
  if (!hybrid) return kind ?? "teach";
  return hybrid.active ?? (hybrid.selection === "auto" ? "ilm" : hybrid.selection);
}

/** The transcript stays complete. Action and status checks read just the
 * relevant flow, falling back to the original history in legacy sessions. */
export function learningMessages(messages: LhMessage[], hybrid: HybridSettings | undefined, kind?: ChatKind, mode?: LearningMode): LhMessage[];
export function learningMessages(messages: readonly LhMessage[], hybrid: HybridSettings | undefined, kind?: ChatKind, mode?: LearningMode): readonly LhMessage[];
export function learningMessages(messages: readonly LhMessage[], hybrid: HybridSettings | undefined,
  kind: ChatKind = "teach", mode = activeLearningMode(hybrid, kind)): readonly LhMessage[] {
  return hybrid ? projectFlowMessages(messages, hybrid.ownership ?? {}, mode, kind) : messages;
}

export function parseHybridPreferences(raw: unknown, base: HybridSettings = DEFAULT_HYBRID): HybridSettings | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).some(k => !["selection", "diagnosis", "checks", "subject"].includes(k))) return null;
  if (obj.selection !== undefined && (typeof obj.selection !== "string" || !["auto", "ilm", "teach", "practice"].includes(obj.selection))) return null;
  if (obj.diagnosis !== undefined && (typeof obj.diagnosis !== "string" || !["active", "situational"].includes(obj.diagnosis))) return null;
  if (obj.checks !== undefined && (typeof obj.checks !== "string" || !["adaptive", "off"].includes(obj.checks))) return null;
  if (obj.subject !== undefined && (typeof obj.subject !== "string" || (obj.subject && !/^[a-z0-9-]{1,64}$/.test(obj.subject)))) return null;
  return { ...base,
    ...(typeof obj.subject === "string" ? { subject: obj.subject || undefined } : {}),
    selection: (obj.selection ?? base.selection) as HybridSettings["selection"],
    diagnosis: (obj.diagnosis ?? base.diagnosis) as HybridSettings["diagnosis"],
    checks: (obj.checks ?? base.checks) as HybridSettings["checks"],
  };
}
