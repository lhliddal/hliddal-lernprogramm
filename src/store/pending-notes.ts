import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PATHS } from "../../config.ts";
import type { ChatSettings } from "../core/contracts/chat.ts";
import type { NotesPdf } from "../agent/subagents/note-sections.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

// The source ledger stays small. Retain the converted input and any PDF
// needed for pending page images only while an import is running.
const directory = join(PATHS.graph, "pending-notes");
const sourceId = /^src_[a-f0-9]{12}$/;
function file(id: string) {
	if (!sourceId.test(id)) throw new Error("Invalid notes source id");
	return join(directory, id + ".json");
}

interface PendingNotes {
	importedAt: string;
	chunks: string[];
	pdf?: NotesPdf;
	comment?: string;
	settings: ChatSettings;
}

export function pendingNoteIds() {
	return existsSync(directory) ? readdirSync(directory)
		.filter(name => /^src_[a-f0-9]{12}\.json$/.test(name)).map(name => name.slice(0, -5)) : [];
}

export function readPendingNotes(id: string): PendingNotes {
	return JSON.parse(readFileSync(file(id), "utf8"));
}

export function savePendingNotes(id: string, input: PendingNotes) {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	writeFileAtomicSync(file(id), JSON.stringify(input), { mode: 0o600 });
}

export function clearPendingNotes(id: string) {
	if (!sourceId.test(id)) return;
	rmSync(file(id), { force: true });
	removeLeftoverTemps(file(id));
}
