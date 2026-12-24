/** A single revision per editor keeps independently open fields mergeable.
 * The payload is the renderer's JSON. Only opaque media IDs reach filenames. */
export interface SavedDraft {
	revision: string;
	payload: string;
	media: string[];
}
export interface DraftPatch {
	changes: { key: string; expected?: string; next?: SavedDraft }[];
	media: Record<string, string>;
}
export interface DraftSnapshot {
	fields: [string, SavedDraft][];
	media: Record<string, string>;
}
