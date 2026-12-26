import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "../../config.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

// Never open a path taken from a source record. A new import of the same
// filename reuses its id, so excerpts are scoped to one import timestamp.
const directory = join(PATHS.graph, "note-excerpts");
function file(id: string) {
	return /^src_[a-f0-9]{12}$/.test(id) ? join(directory, id + ".json") : undefined;
}

export function readNoteExcerpts(id: string, importedAt: string): Map<string, string> {
	const path = file(id);
	if (!path) return new Map();
	try {
		const data = JSON.parse(readFileSync(path, "utf8"));
		if (data.importedAt === importedAt) return new Map(Object.entries<string>(data.excerpts)
			.filter(([, text]) => typeof text === "string" && text.length <= 750));
	} catch { /* Optional evidence, absent for legacy imports. */ }
	return new Map();
}

export function saveNoteExcerpts(id: string, importedAt: string, excerpts: Map<string, string>) {
	const path = file(id);
	if (!path || !excerpts.size) return;
	const previous = readNoteExcerpts(id, importedAt);
	for (const [node, text] of excerpts) previous.set(node, text);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	writeFileAtomicSync(path, JSON.stringify({ importedAt, excerpts: Object.fromEntries(previous) }), { mode: 0o600 });
}

export function clearNoteExcerpts(id: string) {
	const path = file(id);
	if (!path) return;
	rmSync(path, { force: true });
	removeLeftoverTemps(path);
}
