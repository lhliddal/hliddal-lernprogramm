import { IMPORT_EXTENSIONS, MAX_IMPORT_BYTES, notesPathError, TOO_LARGE, UNSUPPORTED_TYPE_MESSAGE } from "@/lib/notes-import-limits";
import type { NotesImportOptions, NotesImportResult } from "./notes-import";

export const notesPath = (file: File): string => file.webkitRelativePath || file.name;
/** Folder imports silently exclude dot-prefixed files and directories below
 * the chosen root. The root is segment 0 and stays importable even when hidden. */
const hiddenInFolder = (file: File): boolean => file.webkitRelativePath.split("/").slice(1).some((part) => part.startsWith("."));
export function inspectNotesFiles(files: readonly File[]) {
	const accepted: File[] = [], errors: string[] = [];
	for (const file of files) {
		if (file.webkitRelativePath && hiddenInFolder(file)) continue;
		const path = notesPath(file);
		const error = notesPathError(path, file.name)
			?? (!IMPORT_EXTENSIONS.test(file.name) ? UNSUPPORTED_TYPE_MESSAGE
				: file.size > MAX_IMPORT_BYTES ? TOO_LARGE : undefined);
		if (error) errors.push(`${path}: ${error}`);
		else accepted.push(file);
	}
	return { accepted, errors };
}

export interface ImportQueueSnapshot {
	importing: boolean;
	errors: string[];
	notices: string[];
	completion: number;
}
export const EMPTY_IMPORT_QUEUE: ImportQueueSnapshot = { importing: false, errors: [], notices: [], completion: 0 };

/** PR198's refill-on-completion, one-request-per-file transport, extended to
 * accept later selections. One instance per page, NOT three workers per click.
 * Only pending/in-flight Files are retained; no retry or persisted upload queue. */
export function createNotesImportQueue(post: (files: readonly File[], options?: NotesImportOptions) => Promise<NotesImportResult[]>) {
	const listeners = new Set<() => void>();
	const pending: { file: File; index: number; options?: NotesImportOptions }[] = [];
	const failures = new Map<number, string>();
	const notices = new Map<number, string>();
	let active = 0, sequence = 0;
	let snapshot = EMPTY_IMPORT_QUEUE;
	const ordered = (map: Map<number, string>) => [...map].sort(([a], [b]) => a - b).map(([, text]) => text);
	const publish = (completed = false) => {
		snapshot = { importing: active > 0 || pending.length > 0, errors: ordered(failures), notices: ordered(notices), completion: snapshot.completion + Number(completed) };
		for (const listener of [...listeners]) listener();
	};
	// Keep synchronous transport failures from recursing through the queue.
	const send = async (file: File, options?: NotesImportOptions) => post([file], options);
	function pump(): void {
		while (active < 3 && pending.length > 0) {
			const { file, index, options } = pending.shift()!;
			active++;
			void (async () => {
				try {
					const [r] = await send(file, options);
					if (!r) throw new Error("Ungültige Antwort beim Import. Prüfe vor einem neuen Versuch den Graphen.");
					if (!r.ok) {
						const details = [r.provider, r.missing?.join(", "), r.slots?.join(", ")].filter(Boolean);
						failures.set(index, `${r.filePath}: ${r.error}${r.code ? `\n${[r.code, ...details].join(" — ")}` : ""}`);
					} else if (r.notice) notices.set(index, `${r.filePath}: ${r.notice}`);
				} catch (error) {
					// Never retry an ambiguous response: the merge may have committed.
					failures.set(index, `${notesPath(file)}: ${error instanceof Error ? error.message : String(error)}`);
				} finally {
					active--;
					pump();
					publish(active === 0 && pending.length === 0);
				}
			})();
		}
	}
	return {
		getSnapshot: () => snapshot,
		subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
		append(files: readonly File[], options?: NotesImportOptions) {
			if (files.length === 0) return;
			if (!snapshot.importing) { failures.clear(); notices.clear(); sequence = 0; }
			const { accepted, errors } = inspectNotesFiles(files);
			for (const error of errors) failures.set(sequence++, error);
			for (const file of accepted) pending.push({ file, index: sequence++, options });
			const hadWork = active > 0 || pending.length > 0;
			pump();
			publish(!hadWork);
		},
	};
}
