import type { HybridSettings } from "./contracts/chat.ts";

export const DEFAULT_HYBRID: HybridSettings = {
  selection: "auto", diagnosis: "active", checks: "adaptive",
};

export function parseHybridPreferences(raw: unknown, base: HybridSettings = DEFAULT_HYBRID): HybridSettings | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).some(k => !["selection", "diagnosis", "checks", "subject"].includes(k))) return null;
  if (obj.selection !== undefined && !["auto", "ilm", "teach", "practice"].includes(String(obj.selection))) return null;
  if (obj.diagnosis !== undefined && !["active", "situational"].includes(String(obj.diagnosis))) return null;
  if (obj.checks !== undefined && !["adaptive", "off"].includes(String(obj.checks))) return null;
  if (obj.subject !== undefined && (typeof obj.subject !== "string" || (obj.subject && !/^[a-z0-9-]{1,64}$/.test(obj.subject)))) return null;
  return { ...base,
    ...(typeof obj.subject === "string" ? { subject: obj.subject || undefined } : {}),
    selection: (obj.selection ?? base.selection) as HybridSettings["selection"],
    diagnosis: (obj.diagnosis ?? base.diagnosis) as HybridSettings["diagnosis"],
    checks: (obj.checks ?? base.checks) as HybridSettings["checks"],
  };
}
