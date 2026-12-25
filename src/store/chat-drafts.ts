import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import type { DraftPatch, DraftSnapshot, SavedDraft } from "../../lib/chat-draft-format.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "./atomic-write.ts";

// The desktop loopback port changes at launch. Keep private, unsent work in
// the local profile, separate from history, search, exports and model input.
const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
function directory(id: string) {
	if (!/^[\w-]{1,200}$/.test(id)) throw new Error("Invalid draft scope");
	return path.join(/* turbopackIgnore: true */ PATHS.data, "drafts", id);
}
function available(id: string) {
	return ["home", "new", "new-practice", "new-isolated"].includes(id)
		|| fs.lstatSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ PATHS.chats, id + ".json"), { throwIfNoEntry: false })?.isFile();
}
function valid(value: SavedDraft) {
	return value && validId(value.revision) && typeof value.payload === "string" &&
		Array.isArray(value.media) && value.media.every(validId);
}
function readFields(file: string) {
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return new Map<string, SavedDraft>();
	if (!stat.isFile()) throw new Error("Invalid draft index");
	const document = JSON.parse(fs.readFileSync(file, "utf8"));
	if (document.version !== 1 || !Array.isArray(document.fields)) throw new Error("Unknown draft format");
	const fields = new Map<string, SavedDraft>(document.fields);
	// A single defective record stays byte for byte; the reader skips only it.
	return fields;
}
function referenced(fields: Map<string, SavedDraft>) {
	return new Set([...fields.values()].flatMap(field => Array.isArray(field?.media) ? field.media.filter(validId) : []));
}

export function readChatDrafts(id: string): DraftSnapshot | undefined {
	const dir = directory(id);
	if (!available(id)) return;
	const fields = readFields(path.join(dir, "index.json"));
	const media: Record<string, string> = {};
	for (const token of referenced(fields)) {
		const file = path.join(dir, token);
		// Only a truly absent image is omitted; other I/O errors fail the read so it can be retried.
		if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
		media[token] = fs.readFileSync(file, "utf8");
	}
	return { fields: [...fields], media };
}

/** One synchronous compare-and-swap. Stage new images first, atomically
 * replace the small index, then retire unused bytes. A queue transfer and
 * the corresponding editor clear commit together, even across a crash. */
export function patchChatDrafts(id: string, patch: DraftPatch) {
	const dir = directory(id);
	if (!available(id)) return 404;
	if (!Array.isArray(patch?.changes) || !patch.media || typeof patch.media !== "object") return 400;
	const index = path.join(dir, "index.json");
	const fields = readFields(index);
	const before = referenced(fields);
	for (const change of patch.changes) {
		if (!change || typeof change.key !== "string" || !change.key || (change.next !== undefined && !valid(change.next))) return 400;
		if (fields.get(change.key)?.revision !== change.expected) return 409;
		if (change.next) fields.set(change.key, change.next);
		else fields.delete(change.key);
	}
	const after = referenced(fields);
	for (const token of after) {
		if (!before.has(token) && (typeof patch.media[token] !== "string" || !patch.media[token])) return 400;
	}
	if (!fields.size) {
		// Publish the empty state before cleanup can remove a referenced file.
		fs.rmSync(index, { force: true });
		deleteChatDrafts(id);
		return 204;
	}
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	for (const token of after) if (!before.has(token)) {
		writeFileAtomicSync(path.join(dir, token), patch.media[token]!, { mode: 0o600 });
	}
	writeFileAtomicSync(index, JSON.stringify({ version: 1, fields: [...fields] }), { mode: 0o600 });
	for (const token of before) if (!after.has(token)) {
		const file = path.join(dir, token);
		fs.rmSync(file, { force: true });
		removeLeftoverTemps(file);
	}
	return 204;
}

export function deleteChatDrafts(id: string) {
	fs.rmSync(directory(id), { recursive: true, force: true });
}
