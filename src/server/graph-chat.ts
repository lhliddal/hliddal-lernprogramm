import { randomUUID } from "node:crypto";
import type { GraphConversation, GraphPlan } from "../agent/subagents/graph-chat.ts";
import { readSubjectCatalog } from "../agent/subjects.ts";
import type { ReviewRun } from "../core/graph-review-types.ts";
import type { GraphSnapshot } from "../core/contracts/graph.ts";
import { filePathLabel } from "../core/file-paths.ts";

export function graphConversation(view: GraphSnapshot, messages: string[]) {
	const catalog = readSubjectCatalog();
	const sources = Object.entries({ ...view.fileSources, ...view.sessions }).map(([id, name]) => ({
		id, label: (id.startsWith("src_") ? filePathLabel(name) : name).slice(0, 160), subject: view.sourceSubjects?.[id],
	}));
	const chat: GraphConversation = {
		messages, sources, subjects: catalog.subjects.map(({ id, title, semester, archived }) => ({ id, title, semester, archived })),
	};
	return { chat, catalog };
}

// No model-supplied paths, ids for new records, instructions or materials.
export function subjectPreview({ chat, catalog }: ReturnType<typeof graphConversation>, plan: GraphPlan) {
	const subjects = [...catalog.subjects];
	const changes: string[] = [];
	const assignments: ReviewRun["operations"] = [];
	const edited = new Set<string>();
	const key = (s: string) => s.trim().normalize().replace(/\s+/gu, " ").toLowerCase();
	function assign(ref: number, subject: string | null, label: string) {
		const source = chat.sources[ref - 1]!;
		if ((source.subject ?? null) === subject) return;
		assignments.push({ kind: "assign", id: source.id, subject });
		changes.push(`Graph · ${source.label} → ${label}`);
	}
	for (const edit of plan.subjects ?? []) {
		const previous = subjects.find(s => s.id === edit.id);
		const title = (edit.title ?? previous?.title ?? "").trim();
		if (!title || (edit.id && !previous) || (previous && edited.has(previous.id)) ||
			(title !== previous?.title && subjects.some(s => s.id !== edit.id && key(s.title) === key(title)))) return;
		const next = { ...previous, id: previous?.id ?? randomUUID(), title, sources: previous?.sources ?? [],
			semester: edit.semester?.trim() ?? previous?.semester ?? "", archived: edit.archived ?? previous?.archived ?? false };
		const label = [title, next.semester, next.archived ? "archiviert" : "aktiv"].filter(Boolean).join(" · ");
		if (!previous || previous.title !== title || !!previous.archived !== next.archived || previous.semester !== next.semester) {
			edited.add(next.id);
			if (previous) subjects[subjects.indexOf(previous)] = next;
			else subjects.push(next);
			changes.push(`Fach · ${previous?.title ?? "Neu"} → ${label}`);
		}
		for (const ref of edit.sources ?? []) assign(ref, next.id, label);
	}
	for (const ref of plan.unassign ?? []) assign(ref, null, "Ohne Fach");
	return { changes, assignments, revision: catalog.revision, subjects: edited.size ? subjects : undefined };
}
