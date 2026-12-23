import { subjectCatalog, updateSubjectCatalog } from "@/src/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET() {
	try { return Response.json(await subjectCatalog(), { headers }); }
	catch { return Response.json({ error: "Fachliste nicht lesbar." }, { status: 500, headers }); }
}

export async function PUT(request: Request) {
	try {
		const result = await updateSubjectCatalog(await request.json().catch(() => null));
		if (!result.ok) return Response.json({ error: result.error }, { status: result.status, headers });
		return Response.json(result.catalog, { headers });
	} catch {
		return Response.json({ error: "Fachliste konnte nicht gespeichert werden." }, { status: 500, headers });
	}
}
