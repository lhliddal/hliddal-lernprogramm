import { copyFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { digest, readSubjectCatalog, subjectCatalogPath, subjectPathAvailable } from "../agent/subjects.ts";
import { isSubjectList, type SubjectCatalog } from "../core/subjects.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

type Snapshot = Omit<SubjectCatalog, "availability">;

async function withAvailability(snapshot: Snapshot): Promise<SubjectCatalog> {
	const paths = new Set(snapshot.subjects.flatMap(subject => subject.sources.map(source => source.path)));
	const entries = await Promise.all([...paths].map(async path => [path, await subjectPathAvailable(path)] as const));
	return { ...snapshot, availability: Object.fromEntries(entries) };
}

export async function subjectCatalog() {
	const { subjects, revision } = readSubjectCatalog();
	return withAvailability({ subjects, revision });
}

type UpdateResult =
	| { ok: true; catalog: SubjectCatalog }
	| { ok: false; status: 400 | 409; error: string };

export async function updateSubjectCatalog(body: unknown): Promise<UpdateResult> {
	const result = saveSubjectCatalog(body);
	return result.ok ? { ok: true, catalog: await withAvailability(result.catalog) } : result;
}

export function saveSubjectCatalog(body: unknown): { ok: true; catalog: Snapshot } | Exclude<UpdateResult, { ok: true }> {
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
	if (before.migrated) copyFileSync(subjectCatalogPath, `${subjectCatalogPath}.${before.revision}.bak`);
	writeFileAtomicSync(subjectCatalogPath, raw, { mode: 0o600 });
	return { ok: true, catalog: { subjects: update.subjects, revision: digest(raw) } };
}
