import type { LhMessage } from "./native-messages.ts";

/** Only successful position results can move a lesson without a question. */
export function successfulPlanPositions(messages: readonly LhMessage[]): Set<string> {
	const ids = new Set<string>();
	for (const message of messages) {
		if (message.role === "toolResult" && message.toolName === "plan_position" &&
			!message.isError && (message.details as { ok?: unknown } | null)?.ok === true) {
			ids.add(message.toolCallId);
		}
	}
	return ids;
}
