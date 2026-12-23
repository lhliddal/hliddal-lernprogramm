export const SOURCE_KINDS = ["typst", "pdf", "tables", "book"] as const;
export const SOURCE_DOCUMENT_TYPES = ["summary", "formula", "script", "book", "tables", "other"] as const;
export const SOURCE_EXAM_STATUSES = ["allowed", "provided", "forbidden", "unknown"] as const;

export type SourceDocumentType = (typeof SOURCE_DOCUMENT_TYPES)[number];
export const SOURCE_DOCUMENT_LABELS: Record<SourceDocumentType, string> = {
	summary: "Zusammenfassung",
	formula: "Formelsammlung",
	script: "Skript",
	book: "Lehrbuch",
	tables: "Tabellenwerk",
	other: "Sonstiges",
};

export type SourceExamStatus = (typeof SOURCE_EXAM_STATUSES)[number];
export const SOURCE_EXAM_LABELS: Record<SourceExamStatus, string> = {
	allowed: "An der Prüfung erlaubt",
	provided: "Wird an der Prüfung abgegeben",
	forbidden: "An der Prüfung verboten (nur zur Vorbereitung)",
	unknown: "Prüfungszulassung unbekannt",
};

export interface SubjectSource {
	label: string;
	path: string;
	kind: (typeof SOURCE_KINDS)[number];
	documentType?: SourceDocumentType;
	exam?: SourceExamStatus;
	editable?: boolean;
}

export interface Subject {
	id: string;
	title: string;
	semester: string;
	sources: SubjectSource[];
	materials?: Record<string, string>;
	archived?: boolean;
	instructions?: string;
}

export interface SubjectCatalog {
	subjects: Subject[];
	revision: string;
	availability: Record<string, boolean>;
}

export interface SubjectChoice {
	id: string;
	title: string;
	semester: string;
	archived?: boolean;
	sources: Array<Pick<SubjectSource, "label" | "exam" | "editable"> & { available: boolean }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonemptyText(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0 && !value.includes("\0");
}

function oneOf(value: unknown, choices: readonly string[]): boolean {
	return typeof value === "string" && choices.includes(value);
}

function isSource(row: unknown): row is SubjectSource {
	return isRecord(row) && nonemptyText(row.label) && nonemptyText(row.path) &&
		oneOf(row.kind, SOURCE_KINDS) &&
		(row.documentType === undefined || oneOf(row.documentType, SOURCE_DOCUMENT_TYPES)) &&
		(row.exam === undefined || oneOf(row.exam, SOURCE_EXAM_STATUSES)) &&
		(row.editable === undefined || typeof row.editable === "boolean");
}

function isSubject(row: unknown): row is Subject {
	return isRecord(row) && typeof row.id === "string" && /^[a-z0-9-]{1,64}$/.test(row.id) &&
		nonemptyText(row.title) && typeof row.semester === "string" &&
		Array.isArray(row.sources) && row.sources.every(isSource) &&
		(row.archived === undefined || typeof row.archived === "boolean") &&
		(row.instructions === undefined || typeof row.instructions === "string") &&
		(row.materials === undefined || (isRecord(row.materials) &&
			Object.entries(row.materials).every(([label, path]) => nonemptyText(label) && nonemptyText(path))));
}

export function isSubjectList(value: unknown): value is Subject[] {
	return Array.isArray(value) && value.every(isSubject) &&
		new Set(value.map(subject => subject.id)).size === value.length;
}
