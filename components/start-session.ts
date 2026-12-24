import { clearOpeningPrompt, OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "./opening-prompt";
import { chatDrafts } from "./chat-drafts";
import { savePreparation } from "./preparation-status";

interface SessionCreation {
	title: string;
	learningIsolated?: boolean;
	hybrid?: import("../src/core/contracts/chat").HybridSettings;
	kind?: "practice";
	graphContext?: { propositions: readonly { id: string; name: string; statement: string }[] };
}

/** Per source-composer instance. Retain a successful creation if storage
 * fails, so an unchanged retry does not create another empty session.
 * Changed text/context/settings is a different start, not a stale title.
 */
export class SessionStarter {
	private created?: { identity: string; id: string };

	async start(body: SessionCreation, fetchLike: typeof fetch, settingsIdentity?: string, files: readonly File[] = [], signal?: AbortSignal): Promise<string> {
		signal?.throwIfAborted();
		const prepare = !body.title.trim() && !files.length;
		const request = prepare ? { ...body, prepare: true } : body;
		const identity = JSON.stringify([request, settingsIdentity]);
		if (this.created?.identity !== identity) {
			if (this.created) clearOpeningPrompt(this.created.id);
			this.created = undefined;
			const res = await fetchLike("/api/chats", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(request),
				signal,
			});
			if (!res.ok) throw new Error(OPENING_PROMPT_FAILURE);
			const result = await res.json() as { id?: unknown; preparation?: unknown };
			// The server may finish creation after the caller has left. It no
			// longer owns a handoff, even if the late response was successful.
			signal?.throwIfAborted();
			if (typeof result.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(result.id)) throw new Error(OPENING_PROMPT_FAILURE);
			this.created = { identity, id: result.id };
			if (prepare && typeof result.preparation === "string") savePreparation(result.id, body.hybrid?.subject, result.preparation);
		}
		const { id } = this.created;
		const target = `/chat/${id}`;
		if (prepare) return target;
		// The source keeps its own draft on creation/storage failure. The
		// destination owns this opening snapshot across the client navigation.
		const drafts = chatDrafts(id);
		await drafts.load();
		signal?.throwIfAborted();
		const draft = drafts.field("composer");
		draft.clear();
		draft.images.add(files);
		draft.save(body.title);
		if (draft.images.images.length !== files.length || !stashOpeningPrompt(id, body.title, false, files.length ? draft.images : undefined)) {
			draft.clear();
			throw new Error(OPENING_PROMPT_FAILURE);
		}
		if (!await drafts.flush() || signal?.aborted) {
			clearOpeningPrompt(id);
			signal?.throwIfAborted();
			throw new Error(OPENING_PROMPT_FAILURE);
		}
		return target;
	}
}
