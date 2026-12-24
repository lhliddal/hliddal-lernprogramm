export const SOURCE_KINDS = ["typst", "pdf", "tables"] as const;
export const SOURCE_EXAM_STATUSES = ["allowed", "provided", "forbidden", "unknown"] as const;

export const SOURCE_DOCUMENT_LABELS = {
	summary: "Zusammenfassung",
	tables: "Tabellenwerk",
} as const;

export function documentType(source: SubjectSource) {
	return source.kind === "tables" ? "tables" : "summary";
}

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
	exam?: SourceExamStatus;
	editable?: boolean;
}

export interface Subject {
	id: string;
	title: string;
	semester: string;
	sources: SubjectSource[];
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
		!("documentType" in row) &&
		(row.exam === undefined || oneOf(row.exam, SOURCE_EXAM_STATUSES)) &&
		(row.editable === undefined || typeof row.editable === "boolean");
}

function isSubject(row: unknown): row is Subject {
	return isRecord(row) && typeof row.id === "string" && /^[a-z0-9-]{1,64}$/.test(row.id) &&
		nonemptyText(row.title) && typeof row.semester === "string" &&
		Array.isArray(row.sources) && row.sources.every(isSource) &&
		(row.archived === undefined || typeof row.archived === "boolean") &&
		(row.instructions === undefined || typeof row.instructions === "string") &&
		!("materials" in row);
}

export function isSubjectList(value: unknown): value is Subject[] {
	return Array.isArray(value) && value.every(isSubject) &&
		new Set(value.map(subject => subject.id)).size === value.length;
}

const subjectLabels = new Map([
	["Analysis III", "Ana III"],
	["Control Systems I", "CS I"],
	["Elektrotechnik", "ET"],
	["Managerial Economics", "ME"],
	["Mechanik 3", "Mech 3"],
	["Einführung in die Mikroökonomie", "Mikro"],
	["Thermodynamik", "Thermo"],
]);

export function subjectLabel(title?: string) {
	if (!title) return undefined;
	const words = title.trim().split(/\s+/);
	return subjectLabels.get(title) ?? (words.length === 1 ? title.slice(0, 8)
		: words.map(word => /^(?:[IVX]+|\d+)$/.test(word) ? word : word[0]).join("").toUpperCase());
}
