import { isSubmissionImageMimeType } from "@/src/core";
import { MAX_IMPORT_BODY_BYTES } from "@/lib/notes-import-limits";

/** Clipboard files and items can expose the same native file through separate
 * JS wrappers. Keep one copy across the two lists and preserve repeats within
 * a list when the learner actually copied the same image more than once. */
export function claimClipboardImages(event: ClipboardEvent, receive?: (files: File[]) => void): boolean {
	const transfer = event.clipboardData;
	if (!receive || event.defaultPrevented || !transfer) return false;
	const files = Array.from(transfer.files ?? []).filter(file => file.type.startsWith("image/"));
	const key = (file: File) => JSON.stringify([file.name, file.size, file.type]);
	const remainingMatches = new Map<string, number>();
	for (const file of files) {
		const signature = key(file);
		remainingMatches.set(signature, (remainingMatches.get(signature) ?? 0) + 1);
	}
	for (const item of Array.from(transfer.items ?? [])) {
		if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
		let file = item.getAsFile();
		if (!file) continue;
		if (!file.type) file = new File([file], file.name, { type: item.type, lastModified: file.lastModified });
		const signature = key(file);
		const matches = remainingMatches.get(signature) ?? 0;
		if (matches) remainingMatches.set(signature, matches - 1);
		else files.push(file);
	}
	if (!files.length) return false;
	event.preventDefault();
	receive(files);
	return true;
}

export type ClipboardImage = { id: number; file: File };

/** Preview URLs belong to the mounted thumbnails. Owners may persist the
 * original files alongside their text, including during an optimistic send. */
export class ClipboardImageDraft {
	images: ClipboardImage[] = [];
	notice = "";
	private nextId = 0;
	constructor(private changed?: () => void) {}

	add(files: readonly File[], restoring = false) {
		const next = [...this.images];
		// The existing Next proxy limit also applies to /api/chat's JSON body.
		// Check encoded size (not just original file size); the final request
		// including other channels is checked after preparation.
		const encodedSize = (file: File) => 4 * Math.ceil(file.size / 3);
		let size = next.reduce((sum, image) => sum + encodedSize(image.file), 0);
		const notices = new Set<string>();
		for (const file of files) {
			if (!file.size || !isSubmissionImageMimeType(file.type)) notices.add("Füge ein Bild im Format PNG, JPEG, WebP oder GIF ein.");
			else if (size + encodedSize(file) >= MAX_IMPORT_BODY_BYTES) notices.add("Die eingefügten Bilder sind zusammen zu gross. Entferne ein Bild oder füge ein kleineres ein.");
			else { next.push({ id: ++this.nextId, file }); size += encodedSize(file); }
		}
		const changed = next.length !== this.images.length;
		this.images = next;
		this.notice = [...notices].join(" ");
		if (!restoring && changed) this.changed?.();
	}

	remove(ids: ReadonlySet<number>) {
		const previous = this.images.length;
		this.images = this.images.filter(image => !ids.has(image.id));
		this.notice = "";
		if (previous !== this.images.length) this.changed?.();
	}

	capture(onChange: () => void, hidden?: ReadonlySet<number>) {
		const visible = this.images.filter(image => !hidden?.has(image.id));
		const files = visible.map(image => image.file);
		const ids = new Set(visible.map(image => image.id));
		return { files, ids, accepted: () => {
			this.remove(ids);
			onChange();
		} };
	}
}
