import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelCatalogEntry } from "../src/core/index.ts";
import { selectableModels } from "../components/settings/selectable-models.ts";

const model = (key: string): ModelCatalogEntry => {
	const [provider, id] = key.split(":") as [string, string];
	return { id, provider, name: id, contextWindow: null, maxTokens: null, cost: null, input: ["text"], reasoning: false, supportedLevels: [] };
};
const offered = (keys: string[], selected?: string) =>
	selectableModels(keys.map(model), (m) => `${m.provider}:${m.id}` === selected).map((m) => `${m.provider}:${m.id}`);

test("Copilot offers only Auto, without touching the same models elsewhere", () => {
	const keys = ["github-copilot-subscription:gpt-6-luna", "github-copilot-subscription:claude-haiku-4.5", "github-copilot-subscription:auto", "chatgpt:gpt-6-luna"];
	assert.deepEqual(offered(keys), ["github-copilot-subscription:auto", "chatgpt:gpt-6-luna"]);
});

test("without Auto, Copilot follows the newest-version rule instead of disappearing", () => {
	assert.deepEqual(offered(["github-copilot-subscription:gpt-5.6-luna", "github-copilot-subscription:gpt-6-luna"]), ["github-copilot-subscription:gpt-6-luna"]);
});

test("each model line keeps its own newest version per provider", () => {
	assert.deepEqual(offered(["chatgpt:gpt-5.6-luna", "chatgpt:gpt-6-luna", "chatgpt:gpt-6-sol", "chatgpt:gpt-6.2-sol", "chatgpt:gpt-6.1-terra", "openai:gpt-5.6-luna"]),
		["chatgpt:gpt-6-luna", "chatgpt:gpt-6.2-sol", "chatgpt:gpt-6.1-terra", "openai:gpt-5.6-luna"]);
	assert.deepEqual(offered(["anthropic:claude-haiku-4-5", "anthropic:claude-haiku-5-5", "anthropic:claude-haiku-5-5-20261001", "anthropic:claude-opus-5", "anthropic:claude-opus-5-5"]),
		["anthropic:claude-haiku-5-5", "anthropic:claude-opus-5-5"]);
	assert.deepEqual(offered(["google:gemini-3-flash-preview", "google:gemini-3.8-flash", "xai:grok-4.20", "xai:grok-4.7", "moonshotai:kimi-k2.6", "moonshotai:kimi-k3"]),
		["google:gemini-3.8-flash", "xai:grok-4.7", "moonshotai:kimi-k3"]);
});

test("sizes, unversioned aliases, and custom endpoints are never treated as old versions", () => {
	const keys = ["groq:openai/gpt-oss-20b", "groq:openai/gpt-oss-120b", "google:gemma-4-26b-a4b-it", "google:gemma-4-31b-it", "claude-code:opus", "claude-code:sonnet", "custom:llama-3", "custom:llama-4"];
	assert.deepEqual(offered(keys), keys);
});

test("the selected older model stays visible", () => {
	const keys = ["chatgpt:gpt-5.6-luna", "chatgpt:gpt-6-luna", "github-copilot-subscription:auto", "github-copilot-subscription:gpt-6-sol"];
	assert.deepEqual(offered(keys, "chatgpt:gpt-5.6-luna"), keys.slice(0, 3));
	assert.deepEqual(offered(keys, "github-copilot-subscription:gpt-6-sol"), keys.slice(1));
});
