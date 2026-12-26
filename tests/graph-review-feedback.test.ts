import assert from "node:assert/strict";
import { it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { verifyReview } from "../src/agent/subagents/graph-review.ts";
import { topicId } from "../src/core/graph-topics.ts";

const nodes = ["a", "b", "c", "d", "e", "f", "g"].map(id => ({
	id, name: id, statement: "Beleg " + id, createdAt: "", aliases: [], provenance: [],
}));
const graph = { nodes, chains: [{ id: "arg", premises: ["a", "c"], conclusion: "d", createdAt: "", provenance: [] }] };
const base = { graph, level: "normal" as const, signal: new AbortController().signal, onProgress() {}, excerpt: () => undefined };
const reason = "Belegt";
const change = { clear: true, reason };

it("adjudicates only competing directions together, keeping the previous state on conflicting verdicts", async () => {
	const independent = { kind: "rename" as const, id: "g", name: "Präziser", ...change };
	const link = { kind: "link" as const, from: "a", to: "b", relation: "Anwendung von" as const, ...change };
	for (const decision of ["apply", "keep"]) {
		const faux = createFauxCore({});
		faux.setResponses([context => {
			const prompt = JSON.stringify(context.messages.filter(m => m.role === "user"));
			assert.doesNotMatch(prompt, /Präziser/);
			assert.match(prompt, /conflicts/);
			return fauxAssistantMessage([fauxToolCall("verify_review", { results: [
				{ number: 1, decision, reason }, { number: 2, decision: "apply", reason },
			] })], { stopReason: "toolUse" });
		}]);
		const reverse = { ...link, from: "b", to: "a" };
		const result = await verifyReview({ ...base, clusters: [], engine: { model: faux.getModel(), streamFn: faux.streamSimple } },
			[independent, link, reverse], new Set());
		assert.deepEqual(result, decision === "apply" ? [independent] : [independent, reverse]);
	}
});

it("checks even clear moves against the old and new topic and complete neighbouring proof only", async () => {
	const faux = createFauxCore({});
	faux.setResponses([context => {
		const prompt = JSON.stringify(context.messages.filter(m => m.role === "user"));
		assert.match(prompt, /Ziel/);
		assert.match(prompt, /Ausgang/);
		assert.match(prompt, /Beleg c/);
		assert.match(prompt, /Beleg d/);
		assert.match(prompt, /Nachbarfach/);
		assert.doesNotMatch(prompt, /Beleg g/);
		return fauxAssistantMessage([fauxToolCall("verify_review", { results: [
			{ number: 1, decision: "keep", reason: "Widerspruch" },
		] })], { stopReason: "toolUse" });
	}]);
	const clusters = [["Ausgang", "a", "b"], ["Ziel", "e", "f"], ["Nachbarfach", "c", "d"]].map(([label, ...members]) => ({
		id: topicId(undefined, label!), label: label!, topic: true as const, members,
	}));
	const result = await verifyReview({ ...base, clusters, engine: { model: faux.getModel(), streamFn: faux.streamSimple } },
		[{ kind: "group", name: "Ziel", members: ["a"], ...change }], new Set());
	assert.deepEqual(result, []);
});
