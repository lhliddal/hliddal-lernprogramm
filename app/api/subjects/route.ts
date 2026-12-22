import { subjectChoices } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	try { return Response.json(await subjectChoices()); }
	catch { return Response.json({ error: "Fachliste nicht lesbar" }, { status: 500 }); }
}
