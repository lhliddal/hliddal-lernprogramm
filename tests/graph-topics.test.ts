import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphChain, GraphNode, Position } from "../src/core/contracts.ts";
import { graphSnapshot, type GraphDeps } from "../src/core/graph.ts";
import { topicId, topicPartition } from "../src/core/graph-topics.ts";
import type { ReviewOperation, ReviewRun } from "../src/core/graph-review-types.ts";
import { settleGraphLayout } from "../src/core/layout-settle.ts";
import { createGraphSimulation } from "../src/core/layout.ts";

const createdAt = "2026-12-26T00:00:00Z";
const node = (id: string, chatId = "A"): GraphNode => ({
	id, name: id, statement: id, aliases: [], createdAt, provenance: [{ chatId, messageId: "m" }],
});
const chain = (premises: string[], conclusion: string): GraphChain => ({
	id: "arg_" + conclusion, premises, conclusion, createdAt, provenance: [{ chatId: "A", messageId: "" }],
});
const run = (...operations: ReviewOperation[]): ReviewRun => ({ id: "run", level: "normal", createdAt, operations });

test("reviewed topic follows merged ids across chats, including junctions, while sources retain their identity", () => {
	const nodes = [node("a"), node("old"), node("b", "B"), node("c", "B"), node("loose", "C")];
	const reviews = [run(
		{ kind: "group", name: "Arbeit", parent: "Energie", members: ["a", "old", "c"] },
		{ kind: "merge", from: "old", into: "b" },
	)];
	const deps = {
		graphStore: { readNodes: () => nodes, readChains: () => [chain(["a", "b"], "c")],
			readSources: () => [], readPositions: () => ({}), readReviews: () => reviews },
		chatStore: { getChat: (id: string) => ({ title: id, hybrid: { subject: "mech" } }) },
	} as unknown as GraphDeps;
	const snap = graphSnapshot(deps, {}, new Map([["mech", "Mechanik"]]));
	const id = topicId("mech", "arbeit", "ENERGIE");
	assert.deepEqual(snap.clusters.find(c => c.id === id), {
		id, topic: true, subjectId: "mech", subjectTitle: "Mechanik", parent: "Energie",
		label: "Arbeit", members: ["a", "arg_c", "b", "c"],
	});
	assert.deepEqual(snap.nodeSessions.b, ["B", "A"]);
	assert.deepEqual(snap.sourceSubjects, { A: "mech", B: "mech", C: "mech" });
	assert.equal(snap.clusters.find(c => c.id === "C")?.label, null);
	reviews.push(run({ kind: "group", name: "Kräfte", members: ["a", "c", "loose"] }));
	const remaining = graphSnapshot(deps).clusters.find(c => c.id === id);
	assert.deepEqual(remaining?.members, ["b"]);
	assert.equal(remaining?.subjectTitle, "mech");
});

test("automatic assignments require two agreeing direct neighbours, respect subjects and never cascade", () => {
	const nodes = ["a", "b", "c", "u", "v", "w", "mixed", "next"].map(id => node(id));
	nodes.push(node("clear", "B"), node("foreign", "C"));
	const chains = [
		chain(["a", "b"], "clear"), chain(["a", "b"], "foreign"),
		chain(["a", "b", "u"], "mixed"), chain(["a", "clear"], "next"),
	];
	const reviews = [run(
		{ kind: "group", name: "Arbeit", members: ["a", "b", "c"] },
		{ kind: "group", name: "Kräfte", members: ["u", "v", "w"] },
	)];
	for (const scope of [{ A: "mech", B: "mech" }, {}] as Record<string, string>[]) {
		const clusters = topicPartition({ nodes, chains }, reviews, { ...scope, C: "another" });
		assert.deepEqual(clusters.find(c => c.label === "Arbeit")?.members, ["a", "b", "c", "clear"]);
		assert.deepEqual(clusters.find(c => c.id === "A")?.members, ["mixed", "next"]);
		assert.deepEqual(clusters.find(c => c.id === "C")?.members, ["foreign"]);
	}
});

test("subject and parent pull bring siblings closer, explicit regroup releases existing anchors", () => {
	function moved(parent?: string, subjectId?: string) {
		const points = [{ id: "a", x: -100, y: 0 }, { id: "b", x: 100, y: 0 }];
		createGraphSimulation(points, [], {
			chargeStrength: 0, gravity: { x: 0, y: 0, strength: 0 },
			clusterPull: { strength: 0.15, clusters: [
				{ members: ["a"], subjectId: "mech", parent: "Energie" },
				{ members: ["b"], subjectId, parent },
			] },
		}).tick();
		return points[0]!.x;
	}
	assert.ok(moved("Energie", "mech") > moved(undefined, "mech"));
	assert.ok(moved(undefined, "mech") > moved("Energie", "foreign"));

	const previous = { a: { x: -1000, y: 0 }, b: { x: 1000, y: 0 }, c: { x: 0, y: 0 } };
	function spread(regroup: boolean) {
		let next: Record<string, Position> = {};
		settleGraphLayout({
			readNodes: () => [node("a"), node("b"), node("c")], readChains: () => [], readPositions: () => previous,
			readReviews: () => [run({ kind: "group", name: "Arbeit", members: ["a", "b", "c"] })],
			writePositions: p => { next = p; },
		}, undefined, regroup);
		return Math.abs(next.a!.x - next.b!.x);
	}
	assert.ok(spread(true) < spread(false) / 2);
});
