/**
 * PARKED DISMISSALS (owner, 2026-10-04): ESC-discard while the turn is
 * still working. Mid-turn the STORED record holds no pending question or
 * problem (the turn hasn't persisted — its messages land at settle), so a
 * dismissal arriving now CANNOT validate; the old behavior was a hard 409,
 * which left the learner trapped with a phantom question until the turn
 * died (the GLM practice-loop incident: the only escape was killing the
 * dev server).
 *
 * The park (owner ruling: "server-side park"): the dismiss route, finding
 * a live turn, parks the intent and answers 202; the turn's settle path
 * (chat-handler onFinish, AFTER persistTurn, BEFORE endTurn — the same
 * ordering law that makes turn-settled imply durable truth) applies it
 * against the freshly persisted record. Validation runs at APPLY time
 * against real state: if the dismissed question/problem really is pending
 * there, the dismissal lands exactly as the route would have written it;
 * if it never materialized (the call errored, the model re-posed and
 * answered), the park is dropped silently — the thing the user dismissed
 * no longer exists.
 *
 * Lives on globalThis, NOT a module-level Map — the same Next.js module
 * instance discipline as turn-liveness: the dismiss route and the
 * chat-handler entry must see the SAME registry or the park is written in
 * one world and read in another. Ephemeral by design; one parked
 * dismissal per chat (last write wins — there is one dock, one discard).
 */

import { ChatInputError, dismissAppends, emit } from "../core";
import { assertPluginQuestionInputAllowed, type DismissInput } from "../core/input-events.ts";
import { activeLearningMode, learningMessages } from "../core/hybrid-settings.ts";
import { preparePluginQuestionDismissal } from "./plugin-questions.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import type { ChatStore, ChatWriteOptions } from "../core/ports.ts";

/** The parked dismissal body — exactly the parsed input the dismiss route
 *  accepted ({type:"dismiss", toolCallId, answer} or
 *  {type:"dismiss-problem", problemCallId}). */
export type ParkedDismissal = unknown;

interface LhGlobal {
	__lhParkedDismissals?: Map<string, ParkedDismissal>;
}

function registry(): Map<string, ParkedDismissal> {
	const g = globalThis as typeof globalThis & LhGlobal;
	return (g.__lhParkedDismissals ??= new Map<string, ParkedDismissal>());
}

/** Park (or overwrite) the chat's dismissal intent. Called by the dismiss
 *  route when a turn owns the chat. */
export function parkDismissal(chatId: string, input: ParkedDismissal): void {
	registry().set(chatId, input);
}

/** Take the chat's parked dismissal (removes it). Returns null when
 *  nothing is parked. */
export function takeParkedDismissal(chatId: string): ParkedDismissal | null {
	const parked = registry().get(chatId);
	if (parked === undefined) return null;
	registry().delete(chatId);
	return parked;
}

/** Use the same projected card as the dock. A running turn may still be
 *  writing a builtin pose, so defer its validation until the actual save.
 *  Plugin occurrences must be validated before the route aborts their turn. */
export function prepareChatDismissal(record: ChatRecord, input: DismissInput) {
	const { hybrid, kind } = record;
	const owner = activeLearningMode(hybrid, kind);
	const messages = learningMessages(record.messages, hybrid, kind, owner);
	assertPluginQuestionInputAllowed(messages, input);
	const pluginAppends = input.type === "dismiss-plugin-question"
		? preparePluginQuestionDismissal({ messages }, input) : undefined;
	return (chatStore: ChatStore, options?: ChatWriteOptions): void => {
		const appends = pluginAppends ?? dismissAppends({ messages }, input);
		const ownership = Object.fromEntries(appends.map(message => [message.id, { owner }]));
		// Keep side exchanges pending until the next budget-checked model call.
		chatStore.saveMessages(record.id, [...record.messages, ...appends], hybrid
			? { ...options, hybrid: { ...hybrid, ownership: { ...hybrid.ownership, ...ownership } } }
			: options);
		// The running turn can still project the saved transcript for ACP settlement.
		if (hybrid && options?.hybrid?.ownership) Object.assign(options.hybrid.ownership, ownership);
		emit("record-changed", { chatId: record.id });
	};
}

/** Apply the chat's parked dismissal, if any, against the current record.
 *  Runs in the turn's onFinish — between persistTurn and endTurn, so a
 *  client reacting to "turn-settled" reads the dismissal already in the
 *  record. The append path is the route's own (dismissAppends); a
 *  ChatInputError means the dismissed thing never materialized — the park
 *  is dropped, silence is the correct outcome. Emits "record-changed"
 *  exactly when something was written. */
export function applyParkedDismissal(chatStore: ChatStore, chatId: string, options?: ChatWriteOptions): void {
	const input = takeParkedDismissal(chatId);
	if (input === null) return;
	const record = chatStore.getChat(chatId);
	if (!record) return;
	try {
		prepareChatDismissal(record, input as DismissInput)(chatStore, options);
	} catch (err) {
		if (err instanceof ChatInputError) return; // never materialized — drop
		throw err;
	}
}
