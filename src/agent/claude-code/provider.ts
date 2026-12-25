import { createProvider, type Api, type Model, type Provider, type SimpleStreamOptions, type StreamFunction } from "@earendil-works/pi-ai";

import { CLAUDE_CODE_API, CLAUDE_CODE_PROVIDER } from "./constants.ts";
import { CLAUDE_CODE_MODEL_ALIASES } from "../../core/contracts/claude-code.ts";

const SHARED_MODEL_FIELDS = {
	api: CLAUDE_CODE_API,
	provider: CLAUDE_CODE_PROVIDER,
	baseUrl: "",
	input: ["text", "image"],
	// Pi-required placeholders, not prices: the CLI's own auth/routing
	// determines charges. Server pricing and the client catalog report unpriced.
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: true,
	// The CLI has no thinking-off switch; effort low is the floor.
	thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
	contextWindow: 1_000_000,
	maxTokens: 128_000,
} satisfies Omit<Model<Api>, "id" | "name">;

export const CLAUDE_CODE_MODELS: readonly Model<Api>[] = CLAUDE_CODE_MODEL_ALIASES.map(alias => ({ ...SHARED_MODEL_FIELDS, ...alias }));

const CATALOG_KEY = Symbol.for("lh.claude-code.models");
const catalogGlobal = globalThis as typeof globalThis & { [CATALOG_KEY]?: Model<Api>[] };

export function setClaudeCodeModels(models: Model<Api>[]): boolean {
	const next = [...new Map(models.map(model => [model.id, model])).values()];
	const changed = JSON.stringify(catalogGlobal[CATALOG_KEY] ?? CLAUDE_CODE_MODELS) !== JSON.stringify(next);
	catalogGlobal[CATALOG_KEY] = next.length ? next : undefined;
	return changed;
}

export function claudeCodeModelFromOffer(id: string, name: string, effort?: readonly string[]): Model<Api> {
	const thinkingLevelMap: Model<Api>["thinkingLevelMap"] = effort?.length ? { ...SHARED_MODEL_FIELDS.thinkingLevelMap } : undefined;
	if (thinkingLevelMap) {
		for (const level of ["low", "medium", "high", "xhigh", "max"] as const) {
			if (!effort?.includes(level)) thinkingLevelMap[level] = null;
		}
	}
	return { ...SHARED_MODEL_FIELDS, id, name, ...(thinkingLevelMap ? { thinkingLevelMap } : {}) };
}

export function createClaudeCodeProvider(streamSimple: StreamFunction<Api, SimpleStreamOptions>): Provider {
	const provider = createProvider({
		id: CLAUDE_CODE_PROVIDER,
		name: "Claude Code",
		auth: { apiKey: { name: "Claude Code CLI", resolve: async () => ({ auth: {}, source: "claude CLI" }) } },
		models: CLAUDE_CODE_MODELS,
		api: { stream: streamSimple, streamSimple },
	});
	const getModels = () => catalogGlobal[CATALOG_KEY] ?? CLAUDE_CODE_MODELS;
	return { ...provider, getModels, getAllModels: getModels };
}
