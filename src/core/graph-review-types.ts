import type { GraphRelation, ProvenancePoint } from "./contracts/graph.ts";

/** The optional parent field is a breadcrumb, including legacy single names. */
export function topicParents(parent?: string): string[] {
	return parent ? parent.split("›").map(part => part.trim()).filter(Boolean) : [];
}

/** Review-only passages stay tied to their source proposition and run. */
export function partId(run: string, id: string, index: number | "basis") {
	return `part_${run}_${id}_${index}`;
}

export type ReviewLevel = "quick" | "normal" | "deep";

// Names are display overrides for existing ids. The preview explanation is transient.
export type ReviewOperation = { decidedBy?: "automatic" | "confirmed" | "manual" } & (
	| { kind: "assign"; id: string; subject: string }
	| { kind: "hide"; id: string }
	| { kind: "split"; id: string; parts: { name: string; statement: string }[] }
	| { kind: "foundation"; id: string; name: string; statement: string; source: ProvenancePoint; dependents: string[] }
	| ({ kind: "link" | "unlink" } & GraphRelation)
	| { kind: "remove"; premises: string[]; conclusion: string }
	| { kind: "ungroup"; subjectId?: string; members: string[] }
	| { kind: "group"; subjectId?: string; name: string; parent?: string; members: string[] }
	| { kind: "rename"; id: string; name: string }
	| { kind: "title"; id: string; name: string }
	| { kind: "merge"; from: string; into: string; combine?: true }
	| { kind: "derive"; premises: string[]; conclusion: string });

export type ReviewSuggestion = ReviewOperation & { reason: string; clear?: boolean };

export interface ReviewRun {
	chat?: true;
	id: string;
	createdAt: string;
	level: ReviewLevel;
	operations: (ReviewOperation | { kind: "assign"; id: string; subject: string | null })[];
}

export interface ReviewStatus {
	last?: Pick<ReviewRun, "id" | "createdAt" | "level"> & { count: number };
	job?: {
		id: string;
		level: ReviewLevel;
		phase: "running" | "ready" | "failed";
		done: number;
		total: number;
		suggestions: ReviewSuggestion[];
		labels?: Record<string, string>;
		chat?: { question: string; answer?: string; changes?: string[] };
		applied?: { label: string; reason: string }[];
		error?: string;
		canResume?: boolean;
		reviewModel?: string;
		tokens: number;
		usage?: { calls: number; input: number; output: number; read: number; write: number };
		retries?: number;
		retry?: string;
		saveError?: string;
	};
}

/** Capture display names before a merge or rename makes the previous label disappear. */
export function reviewLabel(op: ReviewOperation, name: (id: string) => string) {
	switch (op.kind) {
		case "assign": return `Fach der Quelle · ${name(op.id)} → ${name(op.subject)}`;
		case "hide": return `«${name(op.id)}» aus der Karte nehmen`;
		case "split": return `«${name(op.id)}» aufteilen in ${op.parts.map(p => "«" + p.name + "»").join(", ")}`;
		case "foundation": return `«${op.name}» als Voraussetzung für ${op.dependents.map(name).join(", ")} ergänzen`;
		case "group": return `${[op.parent, op.name].filter(Boolean).join(" › ")} · ${op.members.length} Knoten`;
		case "ungroup": return `${op.members.length} Knoten aus Themen lösen`;
		case "rename": return `Knoten · «${name(op.id)}» → «${op.name}»`;
		case "title": return `Quellengruppe · «${name(op.id)}» → «${op.name}»`;
		case "merge": return op.combine ? `«${name(op.into)}» um den Wortlaut von «${name(op.from)}» ergänzen` : `«${name(op.from)}» mit «${name(op.into)}» zusammenführen`;
		case "link":
		case "unlink": return `${op.kind === "unlink" ? "Entfernen · " : ""}${name(op.from)} — ${op.relation} — ${name(op.to)}`;
		case "remove":
		case "derive": return `${op.kind === "remove" ? "Entfernen · " : ""}${op.premises.map(name).join(" ∧ ")} ⟹ ${name(op.conclusion)}`;
	}
}
