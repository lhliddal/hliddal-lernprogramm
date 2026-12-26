export type ReviewLevel = "quick" | "normal" | "deep";

// Names are display overrides for existing ids. The preview explanation is transient.
export type ReviewOperation =
	| { kind: "group"; name: string; parent?: string; members: string[] }
	| { kind: "rename"; id: string; name: string }
	| { kind: "title"; id: string; name: string }
	| { kind: "merge"; from: string; into: string }
	| { kind: "derive"; premises: string[]; conclusion: string };

export type ReviewSuggestion = ReviewOperation & { reason: string };

export interface ReviewRun {
	id: string;
	createdAt: string;
	level: ReviewLevel;
	operations: ReviewOperation[];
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
		error?: string;
		tokens: number;
	};
}
