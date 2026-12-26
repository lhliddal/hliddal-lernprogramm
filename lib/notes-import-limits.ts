/** One import request: file bytes plus a bounded allowance for multipart metadata. */
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
export const MAX_IMPORT_BODY_BYTES = 26 * 1024 * 1024;

/** The file types "Extract files" takes; the client check, server check and picker `accept` all derive from this list. */
const IMPORT_EXTENSION_NAMES = ["txt", "md", "markdown", "rst", "org", "adoc", "tex", "pdf"];
export const IMPORT_EXTENSIONS = new RegExp(`\\.(?:${IMPORT_EXTENSION_NAMES.join("|")})$`, "i");
export const IMPORT_ACCEPT = IMPORT_EXTENSION_NAMES.map((name) => `.${name}`).join(",");
export const UNSUPPORTED_TYPE_MESSAGE = "Dateityp nicht unterstützt. Wähle eine Text-, Markdown- oder PDF-Datei.";
export const TOO_LARGE = "Die Datei überschreitet 25 MB. Teile sie vor dem Import auf.";

// Logical source identity only, never a filesystem path. Preserve punctuation
// so "A: B" and "A_ B" cannot silently become the same graph source.
export function notesPathError(path: string, filename: string): string | undefined {
	if (path.length > 1024) return "Der Pfad ist länger als 1024 Zeichen. Wähle einen Unterordner.";
	if (/[\\\x00-\x1f\x7f]/.test(path)) return "Der Name enthält einen Rückwärtsschrägstrich oder ein Steuerzeichen. Benenne die Datei oder den Ordner um.";
	const parts = path.split("/");
	if (/^[a-z]:\//i.test(path) || parts.some(part => !part || part === "." || part === "..")) return "Ungültiger relativer Pfad. Wähle die Datei direkt aus.";
	if (parts.at(-1) !== filename && path !== filename) return "Dateiname und Pfad stimmen nicht überein. Wähle die Datei erneut aus.";
}

export interface NotesImportProgress {
	filePath: string;
	importedAt: string;
	subject?: string;
	total?: number;
	done: number;
	running: boolean;
}
