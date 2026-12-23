import { subjectChoices } from "@/src/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET() {
	try { return Response.json(await subjectChoices(), { headers }); }
	catch { return Response.json({ error: "Fachliste nicht lesbar." }, { status: 500, headers }); }
}
