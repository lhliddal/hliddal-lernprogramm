import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PATHS } from "../../config.ts";
import type { RenderedPage } from "../agent/tools/local-pdf.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

// Text-only entries remain readable from earlier imports. Images are stored
// once per page, outside the small index that is read for every review.
type Entry = string | { page: number; text?: string };
const directory = join(PATHS.graph, "note-excerpts");
function file(id: string) {
	return /^src_[a-f0-9]{12}$/.test(id) ? join(directory, id + ".json") : undefined;
}

export function readNoteExcerpts(id: string, importedAt: string): Map<string, Entry> {
	const path = file(id);
	const result = new Map<string, Entry>();
	if (!path) return result;
	try {
		const data = JSON.parse(readFileSync(path, "utf8"));
		if (data.importedAt === importedAt) for (const [node, entry] of Object.entries<Entry>(data.excerpts)) {
			if (typeof entry === "string" ? entry.length <= 750 : Number.isSafeInteger(entry?.page) && entry.page > 0 &&
				(entry.text === undefined || typeof entry.text === "string" && entry.text.length <= 750)) result.set(node, entry);
		}
	} catch { /* Optional evidence, absent for legacy imports. */ }
	return result;
}

export async function readNotePage(id: string, importedAt: string, page: number): Promise<RenderedPage> {
	if (!file(id) || !Number.isSafeInteger(page)) throw new Error("Invalid page reference");
	const image = JSON.parse(await readFile(join(directory, id, page + ".json"), "utf8"));
	if (image.importedAt !== importedAt || image.page !== page || typeof image.data !== "string" ||
		!["image/png", "image/jpeg"].includes(image.mimeType)) throw new Error("Invalid page image");
	return { page, data: image.data, mimeType: image.mimeType };
}

export function saveNoteExcerpts(id: string, importedAt: string, excerpts: Map<string, Entry>, image?: RenderedPage) {
	const path = file(id);
	if (!path || !excerpts.size) return;
	const previous = readNoteExcerpts(id, importedAt);
	for (const [node, entry] of excerpts) previous.set(node, entry);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	if (image) {
		mkdirSync(join(directory, id), { recursive: true, mode: 0o700 });
		writeFileAtomicSync(join(directory, id, image.page + ".json"), JSON.stringify({ importedAt, ...image }), { mode: 0o600 });
	}
	writeFileAtomicSync(path, JSON.stringify({ importedAt, excerpts: Object.fromEntries(previous) }), { mode: 0o600 });
}

export function clearNoteExcerpts(id: string) {
	const path = file(id);
	if (!path) return;
	rmSync(path, { force: true });
	removeLeftoverTemps(path);
	rmSync(join(directory, id), { recursive: true, force: true });
}
