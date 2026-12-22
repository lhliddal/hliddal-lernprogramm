import { getChat, isTurnRunning, stores } from "@/src/server";
import { DEFAULT_HYBRID, parseHybridPreferences } from "@/src/core";

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const chat = getChat(id);
  if (!chat) return Response.json({ error: "Not found" }, { status: 404 });
  if (isTurnRunning(id)) return Response.json({ error: "Turn running" }, { status: 409 });
  const parsed = parseHybridPreferences(await req.json().catch(() => null), chat.hybrid ?? DEFAULT_HYBRID);
  const hybrid = parsed && parsed.selection !== (chat.hybrid ?? DEFAULT_HYBRID).selection && parsed.selection !== "auto"
    ? { ...parsed, active: parsed.selection } : parsed;
  if (!hybrid || (chat.learningIsolated && hybrid.subject)) return Response.json({ error: "Invalid hybrid preferences" }, { status: 400 });
  stores.chatStore.saveHybrid(id, hybrid);
  return Response.json({ hybrid });
}
