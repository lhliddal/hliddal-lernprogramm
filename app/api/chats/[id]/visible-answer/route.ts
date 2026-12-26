import { recordFirstVisibleText } from "@/src/server";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
	const { id } = await params;
	const body = await request.json().catch(() => null) as { turnId?: unknown; firstVisibleTextMs?: unknown } | null;
	const { turnId, firstVisibleTextMs } = body ?? {};
	if (typeof turnId !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(turnId)
		|| typeof firstVisibleTextMs !== "number" || !Number.isSafeInteger(firstVisibleTextMs) || firstVisibleTextMs < 0) {
		return Response.json({ error: "Invalid answer timing" }, { status: 400 });
	}
	recordFirstVisibleText(id, turnId, firstVisibleTextMs);
	return new Response(null, { status: 204 });
}
