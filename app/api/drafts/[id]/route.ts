import { patchChatDrafts, readChatDrafts } from "@/src/server";
import { MAX_IMPORT_BODY_BYTES } from "@/lib/notes-import-limits";

type Context = { params: Promise<{ id: string }> };
export async function GET(_request: Request, { params }: Context) {
	const { id } = await params;
	const drafts = readChatDrafts(id);
	return drafts ? Response.json(drafts, { headers: { "Cache-Control": "no-store" } }) : new Response(null, { status: 404 });
}

export async function PUT(request: Request, { params }: Context) {
	const { id } = await params;
	if (Number(request.headers.get("content-length")) > MAX_IMPORT_BODY_BYTES) return new Response(null, { status: 413 });
	const patch = await request.json().catch(() => null);
	return new Response(null, { status: patchChatDrafts(id, patch) });
}
