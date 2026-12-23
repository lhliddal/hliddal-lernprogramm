import type { SubjectSource } from "@/src/core";

export const SUBJECTS_CHANGED = "lh:subjects-changed";
export const NEW_SUBJECT = "@new";
export { SOURCE_EXAM_LABELS as examLabels, SOURCE_DOCUMENT_LABELS as documentLabels } from "@/src/core";

export function sourceKind(path: string, type: SubjectSource["documentType"], previous?: SubjectSource): SubjectSource["kind"] {
	if (!/\.pdf$/i.test(path)) return "book";
	if (previous?.kind === "typst" && previous.path === path) return "typst";
	return type === "tables" ? "tables" : "pdf";
}
