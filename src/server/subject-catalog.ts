import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { digest, readSubjectCatalog, subjectCatalogPath, subjectPathAvailable } from "../agent/subjects.ts";
import { isSubjectList, type SubjectCatalog } from "../core/subjects.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

type Snapshot = Omit<SubjectCatalog, "availability">;

async function withAvailability(snapshot: Snapshot): Promise<SubjectCatalog> {
	const paths = new Map<string, boolean>();
	for (const { sources, materials } of snapshot.subjects) {
		for (const path of Object.values(materials ?? {})) {
			if (!paths.has(path)) paths.set(path, true);
		}
		for (const { path } of sources) paths.set(path, false);
	}
	const entries = await Promise.all([...paths].map(async ([path, directory]) => [path, await subjectPathAvailable(path, directory)] as const));
	return { ...snapshot, availability: Object.fromEntries(entries) };
}

export async function subjectCatalog() {
	return withAvailability(readSubjectCatalog());
}

type UpdateResult =
	| { ok: true; catalog: SubjectCatalog }
	| { ok: false; status: 400 | 409; error: string };

export async function updateSubjectCatalog(body: unknown): Promise<UpdateResult> {
	const update = body as { revision?: unknown; subjects?: unknown } | null;
	if (typeof update?.revision !== "string" || !isSubjectList(update.subjects)) {
		return { ok: false, status: 400, error: "Fachliste oder Revision ist ungültig." };
	}
	// No await between compare and atomic write. The local server is the sole
	// writer during normal use and this preserves edits from concurrent windows.
	const before = readSubjectCatalog();
	if (update.revision !== before.revision) {
		return { ok: false, status: 409, error: "Die Fachliste wurde inzwischen geändert. Lade sie neu, bevor du speicherst." };
	}
	const ids = new Set(update.subjects.map(subject => subject.id));
	if (before.subjects.some(subject => !ids.has(subject.id))) {
		return { ok: false, status: 400, error: "Archiviere bestehende Fächer, damit alte Chats ihre Fachzuordnung behalten." };
	}
	const raw = JSON.stringify(update.subjects, null, "\t") + "\n";
	mkdirSync(dirname(subjectCatalogPath), { recursive: true, mode: 0o700 });
	writeFileAtomicSync(subjectCatalogPath, raw, { mode: 0o600 });
	return { ok: true, catalog: await withAvailability({ subjects: update.subjects, revision: digest(raw) }) };
}
