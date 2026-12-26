import { createHash } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, SimpleStreamOptions, StreamFunction } from "@earendil-works/pi-ai";
import type { DialogueReuse } from "../../core/context-metrics.ts";
import { pdfResultForHistory, toLlmMessages } from "../../core/native-messages.ts";
import { conversationForReuse } from "./reuse-context.ts";

// Only the main chat can vouch for a saved prefix and revalidate source editions.
// Worker prompts, side chats and one-off CLI operations never receive this capability.
export const dialogueKey = Symbol("Claude main dialogue");
export type Dialogue = {
	threshold: number | undefined;
	scope: string;
	onReuse?: (reason: DialogueReuse) => void;
	messages: readonly AgentMessage[];
};
export type DialogueOptions = SimpleStreamOptions & { [dialogueKey]?: Dialogue };

export function withDialogue(stream: StreamFunction, dialogue: Dialogue): StreamFunction {
	return (model, context, options) => stream(model, context, { ...options, [dialogueKey]: dialogue } as DialogueOptions);
}

// Compare the app's transcript before ephemeral navigation cues and PDF projection.
// Mirror persistTurn's removal of pixels. The tool arguments, edition, coverage,
// text and exact answer still have to match, even on a one-word follow-up.
export function dialogueDigest(messages: readonly AgentMessage[], answer?: AssistantMessage): string {
	const hash = createHash("sha256");
	const history = toLlmMessages(messages);
	if (answer) history.push(answer);
	for (const message of history) {
		if (message.role === "system") continue;
		const pdf = message.role === "toolResult" && message.toolName === "pdf" ? message : undefined;
		const [entry] = conversationForReuse([pdf ? pdfResultForHistory(pdf) : message]);
		hash.update(JSON.stringify([message.timestamp, entry, pdf?.details]));
	}
	return hash.digest("hex");
}
