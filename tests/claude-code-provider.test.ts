/**
 * Claude Code provider catalog (src/agent/claude-code/provider.ts).
 *
 * Registered on a fresh pi model collection with a stub stream function, so
 * only the catalog and auth surface are under test here.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { clampThinkingLevel, createAssistantMessageEventStream, createModels, getSupportedThinkingLevels } from "@earendil-works/pi-ai";

import { CLAUDE_CODE_PROVIDER } from "../src/agent/claude-code/constants.ts";
import { claudeCodeModelFromOffer, createClaudeCodeProvider, setClaudeCodeModels } from "../src/agent/claude-code/provider.ts";
import { toModelDto } from "../src/server/model-catalog.ts";
import { selectableModels } from "../components/settings/selectable-models.ts";

function createCollection() {
	const collection = createModels();
	collection.setProvider(createClaudeCodeProvider(() => createAssistantMessageEventStream()));
	return collection;
}

test("lists exactly the opus, sonnet, haiku and fable aliases", () => {
	const models = createCollection().getModels(CLAUDE_CODE_PROVIDER);
	assert.deepEqual(
		models.map((m) => m.id),
		["opus", "sonnet", "haiku", "fable"],
	);
	assert.deepEqual(
		models.map((m) => m.name),
		["Claude Opus", "Claude Sonnet", "Claude Haiku", "Claude Fable"],
	);
});

test("supports low through max thinking and clamps off to low", () => {
	for (const model of createCollection().getModels(CLAUDE_CODE_PROVIDER)) {
		assert.deepEqual(getSupportedThinkingLevels(model), ["low", "medium", "high", "xhigh", "max"]);
		assert.equal(clampThinkingLevel(model, "off"), "low");
		assert.equal(clampThinkingLevel(model, "minimal"), "low");
	}
});

test("accepts text and image input", () => {
	for (const model of createCollection().getModels(CLAUDE_CODE_PROVIDER)) {
		assert.deepEqual(model.input, ["text", "image"]);
	}
});

test("every cost field is zero", () => {
	for (const model of createCollection().getModels(CLAUDE_CODE_PROVIDER)) {
		assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	}
});

test("auth resolves as configured without any key", async () => {
	const collection = createCollection();
	assert.ok(await collection.checkAuth(CLAUDE_CODE_PROVIDER));
	assert.equal((await collection.getAvailable(CLAUDE_CODE_PROVIDER)).length, 4);
});

test("discovery updates existing collections, uses the alias identity and keeps older versions searchable", (t) => {
	const collection = createCollection();
	t.after(() => setClaudeCodeModels([]));
	const current = claudeCodeModelFromOffer("opus", "Opus 5.6", ["low", "medium", "high"]);
	const older = claudeCodeModelFromOffer("claude-opus-5-5", "Opus 5.5");
	assert.equal(setClaudeCodeModels([current, older]), true);
	assert.equal(setClaudeCodeModels([current, older]), false);
	assert.equal(collection.getModel(CLAUDE_CODE_PROVIDER, "opus")?.name, "Opus 5.6");
	assert.equal(collection.getModel(CLAUDE_CODE_PROVIDER, "claude-opus-5-5")?.name, "Opus 5.5");
	assert.equal(collection.getModel(CLAUDE_CODE_PROVIDER, "claude-opus-5-6"), undefined, "resolved alias IDs are not synthesized as choices");
	assert.deepEqual(getSupportedThinkingLevels(current), ["low", "medium", "high"]);
	const catalog = collection.getModels(CLAUDE_CODE_PROVIDER).map(toModelDto);
	assert.deepEqual(selectableModels(catalog, () => false).map(m => m.id), ["opus"]);
	assert.deepEqual(selectableModels(catalog, m => m.id === older.id).map(m => m.id), ["opus", "claude-opus-5-5"]);
});
