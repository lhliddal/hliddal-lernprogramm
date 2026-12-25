import { tmpdir } from "node:os";
import { externalCliEnv } from "../../core/auth-env.ts";
import { claudeCodeModelFromOffer } from "./provider.ts";

/** Read the CLI's selectable IDs. An alias's display name can include its
 * current version, while the ID passed to --model remains the alias. */
export async function probeClaudeCodeModels(binary: string, signal: AbortSignal) {
	const { query } = await import("@anthropic-ai/claude-agent-sdk");
	signal.throwIfAborted();
	const abortController = new AbortController();
	const abort = () => abortController.abort();
	signal.addEventListener("abort", abort, { once: true });
	try {
		async function* noPrompts() {
			if (abortController.signal.aborted) return;
			// Keep the input stream open for initialization without sending a turn.
			await new Promise<void>(resolve => abortController.signal.addEventListener("abort", () => resolve(), { once: true }));
		}
		const session = query({
			prompt: noPrompts(),
			options: {
				pathToClaudeCodeExecutable: binary,
				abortController,
				cwd: tmpdir(),
				env: { ...externalCliEnv(), CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" },
				settingSources: ["user"],
				// Support the same installed CLI versions as the chat transport.
				settingsDelivery: "argv",
				settings: { disableAllHooks: true, env: { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" } },
				tools: [],
				strictMcpConfig: true,
				persistSession: false,
			},
		});
		try {
			const offers = await session.supportedModels();
			return offers.flatMap(offer => {
				const id = offer.value?.trim();
				const name = offer.displayName?.trim();
				// The SDK uses an empty ID for its generic default choice.
				return id && name ? [claudeCodeModelFromOffer(id, name, offer.supportedEffortLevels)] : [];
			});
		} finally {
			session.close();
		}
	} finally {
		signal.removeEventListener("abort", abort);
		abortController.abort();
	}
}
