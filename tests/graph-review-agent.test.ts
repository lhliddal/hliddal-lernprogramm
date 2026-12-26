import assert from "node:assert/strict";
import { it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import { reviewGraph } from "../src/agent/subagents/graph-review.ts";
import type { GraphNode } from "../src/core/contracts.ts";

function node(i: number): GraphNode {
	return {
		id: `n_${i}`, name: `Formel ${i}`, statement: `Thema ${i % 3}, Aussage ${i}`,
		createdAt: "", aliases: [], provenance: [{ chatId: i < 45 ? "a" : "b", messageId: String(i) }],
	};
}

function engine(steps: FauxResponseStep[]) {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function submit(
	merges: { from: string; into: string; reason: string }[] = [],
	derivations: { premises: string[]; conclusion: string; reason: string }[] = [],
) {
	return fauxAssistantMessage([fauxToolCall("submit_review", { merges, derivations })], { stopReason: "toolUse" });
}

it("reviews quick hotspots once, covers the graph in thematic batches and uses excerpts only in deep mode", async () => {
	const nodes = Array.from({ length: 60 }, (_, i) => node(i));
	nodes[59]!.name = nodes[58]!.name;
	for (const level of ["quick", "normal", "deep"] as const) {
		const seen = new Set<string>();
		const progress: number[] = [];
		let total = 0;
		let calls = 0;
		const step: FauxResponseStep = context => {
			const tools = context.messages.flatMap(m => m.role === "system" ? m.toolsAdded ?? [] : []);
			assert.deepEqual(tools.map(tool => tool.name), ["submit_review"]);
			const user = context.messages.find(m => m.role === "user");
			assert.ok(user);
			const batch = JSON.parse(typeof user.content === "string" ? user.content : user.content.map(part => part.type === "text" ? part.text : "").join(""));
			for (const n of batch.nodes) seen.add(n.id);
			if (level === "deep") {
				assert.equal(batch.excerpts.length, 1);
				assert.equal(batch.excerpts[0].ids.length, batch.nodes.length);
				if (!calls) assert.ok(batch.nodes.some((n: GraphNode) => Number(n.id.slice(2)) >= 45));
			} else assert.deepEqual(batch.excerpts, []);
			calls++;
			return submit();
		};
		const suggestions = await reviewGraph({
			graph: { nodes, chains: [] }, level, signal: new AbortController().signal,
			engine: engine(Array(10).fill(step)),
			excerpt: () => { assert.equal(level, "deep"); return "One shared passage"; },
			onProgress: (done, count) => { progress.push(done); total = count; },
		});
		assert.deepEqual(suggestions, []);
		assert.equal(calls, total);
		assert.deepEqual(progress, Array.from({ length: total + 1 }, (_, i) => i));
		if (level === "quick") {
			assert.equal(calls, 1);
			assert.ok(seen.size < nodes.length && seen.has("n_58") && seen.has("n_59"));
		} else assert.equal(seen.size, nodes.length);
	}
});

it("allows only references from the batch and accounts for the retry", async () => {
	const from = "n_1", into = "n_2", reason = "Identisch";
	const valid = { from, into, reason };
	const chain = { premises: [into], conclusion: "n_3", reason: "Direkte Folge" };
	let requests = 0;
	const suggestions = await reviewGraph({
		graph: { nodes: [node(1), node(2), node(3)], chains: [] },
		level: "normal", signal: new AbortController().signal,
		engine: engine([() => submit([{ ...valid, from: "unseen" }]), () => submit([valid], [chain])]),
		excerpt: () => undefined, onProgress: () => {}, onUsage: () => { requests++; },
	});
	assert.equal(requests, 2);
	assert.deepEqual(suggestions, [{ kind: "merge", ...valid }, { kind: "derive", ...chain }]);
});
