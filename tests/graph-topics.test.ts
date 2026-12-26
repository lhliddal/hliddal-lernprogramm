import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphChain, GraphNode, Position } from "../src/core/contracts.ts";
import { graphSnapshot, type GraphDeps } from "../src/core/graph.ts";
import { topicId, topicPartition } from "../src/core/graph-topics.ts";
import type { ReviewOperation, ReviewRun, ReviewSuggestion } from "../src/core/graph-review-types.ts";
import { getGraph } from "../src/core/graph-ledgers.ts";
import { protectedPlacement, personalPlacements, preserveReviewedConnections } from "../src/core/review-structure.ts";
import { settleGraphLayout } from "../src/core/layout-settle.ts";

const createdAt = "2026-12-26T00:00:00Z";
const node = (id: string, chatId = "A"): GraphNode => ({
	id, name: id, statement: id, aliases: [], createdAt, provenance: [{ chatId, messageId: "m" }],
});
const chain = (premises: string[], conclusion: string): GraphChain => ({
	id: "arg_" + conclusion, premises, conclusion, createdAt, provenance: [{ chatId: "A", messageId: "" }],
});
const run = (...operations: ReviewOperation[]): ReviewRun => ({ id: "run", level: "normal", createdAt, operations });

test("reviewed paths and detachments supersede extraction, undo restores the original topic", () => {
	const nodes = ["a", "b", "c", "d", "e"].map(id => ({ ...node(id), initialTopic: { name: "Orbitale", parent: "Atombau" } }));
	const changes = run(
		{ kind: "group", name: "Bindungen", members: ["a"], decidedBy: "confirmed" },
		{ kind: "ungroup", members: ["b"], decidedBy: "manual" },
	);
	const paths = (reviews: ReviewRun[]) => topicPartition({ nodes, chains: [] }, reviews, { A: "chem" })
		.filter(c => c.topic).map(c => [c.label, c.members]);
	assert.deepEqual(paths([changes]), [["Bindungen", ["a"]], ["Orbitale", ["c", "d", "e"]]]);
	assert.deepEqual(paths([]), [["Orbitale", ["a", "b", "c", "d", "e"]]]);
});

test("historical topics are editable while new personal decisions survive merges", () => {
	const old = run({ kind: "group", name: "Basis", members: ["x", "y", "z", "w"] });
	const changes = run(
		{ kind: "ungroup", members: ["x"], decidedBy: "manual" },
		{ kind: "group", name: "Neu", members: ["y"], decidedBy: "confirmed" },
		{ kind: "group", name: "Automatisch", members: ["z"], decidedBy: "automatic" },
	);
	const nodes = [{ ...node("a"), mergedIds: ["x"] }, node("y"), node("z"), node("w")];
	assert.deepEqual(personalPlacements([old, changes], nodes), new Set(["a", "y"]));
	const approvedBeforePolicy = run({ kind: "group", name: "Basis", members: ["x"] });
	Object.assign(approvedBeforePolicy.operations[0]!, { origin: "confirmed" });
	assert.equal(personalPlacements([old, approvedBeforePolicy], nodes).size, 0);
});

test("reviewed relationships stay protected after merging aliases, including removed joint derivations", () => {
	const old = run(
		{ kind: "link", from: "b", to: "alias", relation: "Analogie zu" },
		{ kind: "remove", premises: ["alias", "b"], conclusion: "c", decidedBy: "confirmed" },
		{ kind: "unlink", from: "b", to: "a", relation: "Anwendung von", decidedBy: "manual" },
		{ kind: "derive", premises: ["c"], conclusion: "d", decidedBy: "automatic" },
	);
	const graph = { nodes: [{ ...node("a"), mergedIds: ["alias"] }, node("b"), node("c"), node("d")], chains: [] };
	const proposals: ReviewSuggestion[] = [
		{ kind: "unlink", from: "a", to: "b", relation: "Analogie zu", reason: "A" },
		{ kind: "derive", premises: ["b", "a"], conclusion: "c", reason: "B" },
		{ kind: "link", from: "b", to: "a", relation: "Anwendung von", reason: "C" },
		{ kind: "link", from: "a", to: "b", relation: "Anwendung von", reason: "D" },
		{ kind: "remove", premises: ["c"], conclusion: "d", reason: "E" },
		{ kind: "derive", premises: ["b"], conclusion: "c", reason: "F" },
	];
	assert.deepEqual(preserveReviewedConnections([old], graph, proposals), proposals.slice(3));
});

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

test("neighbour votes require two agreeing direct neighbours, respect subjects and never cascade", () => {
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

test("a unique local title takes precedence over derivation neighbours", () => {
	const nodes = [node("a"), node("b"), node("c"), node("foreign", "B"), node("Spur")];
	const reviews = [run(
		{ kind: "group", name: "Eigenwerte", members: ["a", "b"] },
		{ kind: "group", name: "Spur", members: ["c"] },
		{ kind: "group", name: "Drehungen", members: ["foreign"] },
	)];
	const chains = [chain(["a", "b", "foreign"], "Spur")];
	const local = topicPartition({ nodes, chains }, reviews, { A: "algebra", B: "mechanics" });
	assert.deepEqual(local.find(c => c.label === "Spur")?.members, ["Spur", "c"]);
	const noSubject = topicPartition({ nodes, chains }, reviews, { B: "mechanics" });
	assert.deepEqual(noSubject.find(c => c.id === "A")?.members, ["Spur"]);
});

test("exact titles fill gaps only for unique active topics and never override explicit choices", () => {
	const nodes = [
		node("a"), { ...node("b"), name: "Root Locus" }, node("c"),
		{ ...node("mixed"), name: "  root   LOCUS " }, { ...node("removed"), name: "Root Locus" },
		node("next"), node("Spur"), node("Empty"), node("Root locus rule"),
		node("foreign", "B"), node("Root Locus", "C"),
	];
	const reviews = [run(
		{ kind: "group", name: "Root Locus", members: ["a", "removed", "foreign"] },
		{ kind: "group", name: "Spur", parent: "I", members: ["b"] },
		{ kind: "group", name: "Spur", parent: "II", members: ["c"] },
		{ kind: "group", name: "Empty", members: ["removed"] },
		{ kind: "ungroup", members: ["removed"] },
	)];
	const chains = [chain(["a", "b"], "mixed"), chain(["a", "mixed"], "next")];
	const clusters = topicPartition({ nodes, chains }, reviews, { A: "controls", B: "other" });
	assert.deepEqual(clusters.find(c => c.id === topicId("controls", "Root Locus"))?.members, ["a", "mixed"]);
	assert.deepEqual(clusters.find(c => c.id === "A")?.members, ["Empty", "Root locus rule", "Spur", "next", "removed"]);
	assert.deepEqual(clusters.find(c => c.id === "C")?.members, ["Root Locus"]);
});

test("stale coordinates cannot anchor a new topic", async () => {
	const previous = { a: { x: -1000, y: 0 }, b: { x: 1000, y: 0 }, c: { x: 0, y: 0 } };
	async function spread() {
		let next: Record<string, Position> = {};
		await settleGraphLayout({
			readNodes: () => [node("a"), node("b"), node("c")], readChains: () => [], readPositions: key => key ? {} : previous,
			readReviews: () => [run({ kind: "group", name: "Arbeit", members: ["a", "b", "c"] })],
			writePositions: p => { next = p; },
		});
		return Math.abs(next.a!.x - next.b!.x);
	}
	assert.ok(await spread() < 1000);
});

test("a local application follows the base rather than proof neighbours, without a placement cascade", () => {
	const nodes = ["a","b","c","x","y"].map(id => node(id));
	const reviews = [run({ kind: "group", name: "Dynamik", members: ["a","b"] },
		{ kind: "group", name: "Statik", members: ["c"] })];
	const relations = [
		{ from: "x", relation: "Anwendung von" as const, to: "c" },
		{ from: "y", relation: "Spezialfall von" as const, to: "x" },
	];
	const result = topicPartition({ nodes, chains: [chain(["a","b"], "x")], relations }, reviews, { A: "mech" });
	assert.deepEqual(result.find(c => c.label === "Statik")?.members, ["c","x"]);
	assert.deepEqual(result.find(c => c.id === "A")?.members, ["y"]);
});

test("each subject owns its path, repeated sources add no weight and one detachment leaves the other intact", () => {
	const graph = getGraph({ readNodes: () => [
		{ ...node("x"), initialTopic: { name: "Analysis" } },
		{ ...node("x", "B"), initialTopic: { name: "Systeme" } },
		node("x", "C"), node("a"), node("b", "B"),
	], readChains: () => [] });
	assert.equal(graph.nodes.length, 3);
	const sources = { A: "math", B: "control", C: "control" };
	const initial = run({ kind: "group", name: "Analysis", members: ["a"] },
		{ kind: "group", name: "Systeme", members: ["b"] });
	const paths = (runs: ReviewRun[]) => topicPartition(graph, runs, sources)
		.filter(c => c.members.includes("x")).map(c => [c.subjectId, c.label]).sort();
	assert.deepEqual(paths([initial]), [["control", "Systeme"], ["math", "Analysis"]]);
	const detach = run({ kind: "ungroup", subjectId: "control", members: ["x"], decidedBy: "manual" });
	const placed = personalPlacements([detach], graph.nodes, sources);
	const move = { kind: "ungroup" as const, members: ["x"] };
	assert.ok(protectedPlacement(placed, { ...move, subjectId: "control" }));
	assert.ok(!protectedPlacement(placed, { ...move, subjectId: "math" }));
	assert.deepEqual(paths([initial, detach]), [["control", null], ["math", "Analysis"]]);
});
