import { topicPartition } from "../src/core/graph-topics.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphChain, GraphNode } from "../src/core/contracts/graph.ts";
import { inferredChainId, projectReviews, validSuggestions } from "../src/core/graph-review.ts";
import type { ReviewOperation, ReviewRun, ReviewSuggestion } from "../src/core/graph-review-types.ts";

const createdAt = "2026-12-26T00:00:00Z";
const provenance = (id: string) => [{ chatId: id, messageId: "m" }];
const node = (id: string): GraphNode => ({
	id, name: id, statement: id + " statement", aliases: [id + " alias"], createdAt, provenance: provenance(id),
});
const chain = (id: string, premises: string[], conclusion: string): GraphChain => ({
	id, premises, conclusion, createdAt, provenance: provenance(id),
});
const run = (...operations: ReviewOperation[]): ReviewRun => ({ id: "run", level: "normal", createdAt, operations });

test("review merges retain target wording, aliases and source evidence without editing either ledger", () => {
	const graph = {
		nodes: ["a", "b", "c", "x", "y"].map(node),
		chains: [chain("first", ["a", "b"], "x"), chain("second", ["c"], "x"), chain("independent", ["y"], "x")],
	};
	const original = structuredClone(graph);
	const first = run({ kind: "merge", from: "a", into: "b" });
	const second = run({ kind: "merge", from: "b", into: "c" });
	const reviewed = projectReviews(graph, [first, second]);
	const target = reviewed.nodes.find(n => n.id === "c")!;
	assert.equal(target.statement, "c statement");
	assert.deepEqual(target.mergedIds, ["a", "b"]);
	assert.deepEqual(target.aliases, ["c alias", "a statement", "a alias", "b statement", "b alias"]);
	assert.deepEqual(target.provenance.map(p => p.chatId), ["c", "a", "b"]);
	assert.deepEqual(reviewed.chains.map(c => c.premises), [["c"], ["y"]]);
	assert.deepEqual(reviewed.chains[0]!.provenance.map(p => p.chatId), ["first", "second"]);
	assert.deepEqual(projectReviews(graph, [first]).nodes.map(n => n.id), ["b", "c", "x", "y"]);
	assert.deepEqual(graph, original);
});

test("preview rejects cycles, malformed proposals, missing ids and provable links, respecting joint premises", () => {
	const graph = {
		nodes: ["a", "b", "x", "y"].map(node),
		chains: [chain("first", ["a", "b"], "x"), chain("second", ["x"], "y")],
	};
	const valid: ReviewSuggestion = { kind: "derive", premises: ["a"], conclusion: "y", reason: "independent" };
	const suggestions: ReviewSuggestion[] = [
		{ kind: "merge", from: "a", into: "y", reason: "cycle" },
		{ kind: "derive", premises: ["y"], conclusion: "a", reason: "cycle" },
		{ kind: "derive", premises: ["a", "b"], conclusion: "y", reason: "transitive" },
		{ kind: "derive", premises: ["y"], conclusion: "y", reason: "self" },
		{ kind: "derive", premises: [], conclusion: "a", reason: "empty" },
		{ kind: "derive", premises: ["a", "a"], conclusion: "y", reason: "repeated" },
		{ kind: "derive", premises: ["z"], conclusion: "a", reason: "unknown" },
		{ kind: "derive", premises: ["a"], conclusion: "y", reason: "  " },
		valid, valid,
	];
	assert.deepEqual(validSuggestions(graph, suggestions), [valid]);
});

test("inference has its own stable identity, yields to a source and disappears if an endpoint is deleted", () => {
	const graph = { nodes: ["a", "b", "c", "x"].map(node), chains: [chain("original", ["a", "b", "c"], "x")] };
	const derive = { kind: "derive" as const, premises: ["a", "b"], conclusion: "x" };
	const review = run(derive);
	const inferred = projectReviews(graph, [review]).chains;
	assert.deepEqual(inferred, [graph.chains[0], {
		...chain(inferredChainId(review.id, derive), ["a", "b"], "x"), inferred: true, provenance: [],
	}]);
	const backed = { ...graph, chains: [chain("source", ["b", "a"], "x")] };
	assert.deepEqual(projectReviews(backed, [review]), backed);
	const removed = { nodes: graph.nodes.slice(1), chains: [] };
	assert.deepEqual(projectReviews(removed, [review]), removed);
	const merge: ReviewSuggestion = { kind: "merge", from: "b", into: "a", reason: "duplicate" };
	assert.deepEqual(validSuggestions({ ...graph, chains: inferred }, [merge]), []);
	assert.deepEqual(validSuggestions(graph, [{ ...derive, reason: "inference" }, merge]), [merge]);
});

test("only visible labels can change and a merge does not transfer a discarded node's proposed name", () => {
	const graph = { nodes: ["a", "b", "c", "d"].map(node), chains: [] };
	const region = { id: "source", subjectTitle: "Mechanik", label: "Alt", members: ["a", "b", "c", "d"] };
	const rename = { kind: "rename", id: "b", name: "Moment", reason: "Begriff" } as const;
	const title = { kind: "title", id: "source", name: "Statik", reason: "Thema" } as const;
	const merge = { kind: "merge", from: "a", into: "b", reason: "Identisch" } as const;
	assert.deepEqual(validSuggestions(graph, [
		{ ...rename, id: "a" }, { ...rename, name: "b" }, { ...rename, id: "unknown" },
		{ ...title, name: "Mechanik" }, { ...title, name: "Alt" }, { ...title, id: "b" },
		{ ...rename, name: " " }, { ...rename, name: "a".repeat(81) },
		rename, { ...rename, name: "Drehmoment" }, title, title, merge,
	], [region]), [merge, rename, title]);
	assert.deepEqual(validSuggestions(graph, [title, merge], [{ ...region, members: ["a", "b", "c"] }]), [merge]);
});

test("topics stay within subjects, skip conflicting members and allow adding a single node to an existing path", () => {
	const graph = { nodes: ["a", "b", "c", "d", "x"].map(node), chains: [] };
	const subjects = { a: "math", b: "math", c: "math", d: "math", x: "control" };
	const group = { kind: "group", name: "Eigenwerte", parent: "Lineare Algebra", reason: "Bezug" } as const;
	const valid = { ...group, members: ["a", "b", "c"] };
	const proposals: ReviewSuggestion[] = [
		{ ...group, members: ["a", "b", "x"] },
		{ ...group, members: ["a", "b", "c", "d"] },
		{ ...group, name: "Kern", members: ["d"] },
		{ ...group, parent: "Eigenwerte", members: ["a", "b", "c"] },
	];
	assert.deepEqual(validSuggestions(graph, proposals, [], subjects), [valid]);
	const nested = { ...valid, parent: "Mathematik › Lineare Algebra" };
	assert.deepEqual(validSuggestions(graph, [{ ...nested, parent: "Mathematik›Lineare Algebra" }], [], subjects), [nested]);
	assert.deepEqual(validSuggestions(graph, [{ ...nested, name: "Lineare Algebra" }], [], subjects), []);
	const existing = topicPartition(graph, [run(valid)], subjects);
	const extension = { ...group, members: ["d"] };
	assert.deepEqual(validSuggestions(graph, [valid, extension], existing, subjects), [extension]);
});

test("dissolving topics and removing associations survives projection without mutating sources", () => {
	const graph = { nodes: ["a", "b", "c"].map(node), chains: [chain("ab", ["a"], "b"), chain("ac", ["a"], "c")] };
	const link = { kind: "link", from: "c", to: "b", relation: "Gegensatz zu" } as const;
	const before = run({ kind: "group", members: ["a", "b", "c"], name: "Alt" }, link);
	const detach = run({ kind: "ungroup", members: ["a"] }, { ...link, kind: "unlink", from: "b", to: "c" });
	assert.equal(projectReviews(graph, [before]).relations?.length, 1);
	assert.deepEqual(projectReviews(graph, [before, detach]), graph);
	assert.deepEqual(topicPartition(graph, [before, detach], {}).find(c => c.topic)?.members, ["b", "c"]);
	assert.ok(!topicPartition(graph, [before, detach, run({ kind: "ungroup", members: ["b", "c"] })], {}).some(c => c.topic));
});

test("hiding a fragment removes whole arguments and associations only in the reviewed view", () => {
	const graph = { nodes: ["a", "b", "c"].map(node), chains: [chain("arg", ["a", "b"], "c")] };
	const link = { kind: "link", from: "a", to: "b", relation: "Voraussetzung für" } as const;
	const hide = { kind: "hide", id: "a" } as const;
	assert.deepEqual(validSuggestions(graph, [{ ...hide, reason: "Artefakt", clear: true }]), [{ ...hide, reason: "Artefakt" }]);
	const view = projectReviews(graph, [run(link), run(hide)]);
	assert.deepEqual(view.nodes.map(n => n.id), ["b", "c"]);
	assert.deepEqual(view.chains, []);
	assert.equal(view.relations, undefined);
	assert.equal(graph.chains.length, 1);
	assert.equal(projectReviews(graph, [run({ kind: "merge", from: "b", into: "a" }), run(hide)]).nodes.length, 1);
});

test("split preserves the exact source, topic and independent ids, and never redistributes an inference", () => {
	const graph = { nodes: [{ ...node("a"), statement: "Erster Satz. Zweiter Satz." }, node("b"), node("c")], chains: [] };
	const topic = run({ kind: "group", name: "Geometrie", members: ["a", "b", "c"] });
	const parts = [{ name: "Eins", statement: "Erster Satz." }, { name: "Zwei", statement: "Zweiter Satz." }];
	const split = { kind: "split", id: "a", parts, reason: "Eigenständig" } as const;
	assert.deepEqual(validSuggestions(graph, [{ ...split, clear: true }]), [split]);
	assert.deepEqual(validSuggestions(graph, [{ ...split, parts: [parts[0]!, { name: "Neu", statement: "Frei erfunden." }] }]), []);
	const result = projectReviews(graph, [topic, run(split)]);
	assert.equal(result.nodes.length, 4);
	assert.deepEqual(result.nodes.slice(2).map(n => [n.name, n.statement, n.provenance]), parts.map(p => [p.name, p.statement, provenance("a")]));
	assert.equal(topicPartition(result, [topic, run(split)], {}).find(c => c.topic)?.members.length, 4);
	const linked = { ...graph, chains: [chain("x", ["a"], "c")] };
	assert.deepEqual(validSuggestions(linked, [split]), []);
	assert.deepEqual(projectReviews(linked, [run(split)]), linked);
});

test("a method can absorb a detail without promoting its proof or unrelated links", () => {
	const graph = {
		nodes: ["method", "detail", "example", "base"].map(node),
		chains: [chain("use", ["detail"], "example")],
		relations: [
			{ from: "detail", relation: "Anwendung von" as const, to: "method" },
			{ from: "base", relation: "Voraussetzung für" as const, to: "method" },
		],
	};
	const op = { kind: "merge", combine: true, from: "detail", into: "method", reason: "Teilschritt" } as const;
	assert.deepEqual(validSuggestions(graph, [op]), [op]);
	const result = projectReviews(graph, [run(op)]);
	assert.deepEqual(result.relations, [graph.relations[1]]);
	assert.deepEqual(result.chains[0]?.premises, ["method"]);
	assert.equal(result.nodes.find(n => n.id === "method")?.statement, "method statement\n\ndetail statement");
	for (const extra of [chain("proof", ["base"], "detail"), chain("joint", ["method", "detail"], "example")]) {
		assert.deepEqual(validSuggestions({ ...graph, chains: [extra] }, [op]), []);
	}
	assert.deepEqual(validSuggestions({ ...graph, relations: [{ from: "detail", relation: "Analogie zu", to: "base" }] }, [op]), []);
});

test("complementary fragments keep both wordings and require an explicit choice", () => {
	const graph = { nodes: [node("a"), node("b")], chains: [] };
	const op = { kind: "merge", combine: true, from: "b", into: "a", reason: "Zwei Teile" } as const;
	assert.deepEqual(validSuggestions(graph, [{ ...op, clear: true }]), [op]);
	const [n] = projectReviews(graph, [run(op)]).nodes;
	assert.equal(n!.statement, "a statement\n\nb statement");
	assert.deepEqual(n!.provenance, [...provenance("a"), ...provenance("b")]);
	assert.equal(graph.nodes[0]!.statement, "a statement");
});

test("conflicting directions across batches cannot create a pair of opposing special cases", () => {
	const graph = { nodes: ["a", "b"].map(node), chains: [] };
	const link = { kind: "link", from: "a", to: "b", relation: "Spezialfall von", reason: "Fall" } as const;
	const other = { ...link, from: "b", to: "a" };
	assert.deepEqual(validSuggestions(graph, [link, other]), []);
	assert.deepEqual(validSuggestions(projectReviews(graph, [run(link)]), [other]), []);
	assert.deepEqual(validSuggestions(graph, [{ ...link, relation: "Analogie zu" }, { ...other, relation: "Analogie zu" }]).length, 1);
});

test("review can place one identity independently in two evidenced subjects", () => {
	const shared = { ...node("x"), provenance: [...provenance("a"), ...provenance("b")] };
	const graph = { nodes: [shared, ...["a","aa","b","bb"].map(node)], chains: [] };
	const sources = { a: "math", aa: "math", b: "control", bb: "control" };
	const changes: ReviewSuggestion[] = [
		{ kind: "group", subjectId: "math", name: "Analysis", members: ["x","a","aa"], reason: "math" },
		{ kind: "group", subjectId: "control", name: "Systeme", members: ["x","b","bb"], reason: "control" },
	];
	const accepted = validSuggestions(graph, changes, [], sources);
	assert.deepEqual(accepted, changes);
	const topics = topicPartition(graph, [run(...accepted)], sources);
	assert.deepEqual(topics.filter(t => t.members.includes("x")).map(t => t.label).sort(), ["Analysis", "Systeme"]);
	assert.deepEqual(validSuggestions(graph, [{ kind: "ungroup", members: ["x"], reason: "ambiguous" }], topics, sources), []);
});

test("a reviewed detail has one parent, can contain examples and cannot own another detail", () => {
	const graph = { nodes: ["a", "b", "c", "d"].map(node), chains: [] };
	const link = (from: string, to: string, relation: "Detail von" | "Inhalt von" = "Detail von") =>
		({ kind: "link", from, to, relation, reason: "Vertiefung" } as const);
	const detail = link("b", "a"), example = link("c", "b", "Inhalt von");
	assert.deepEqual(validSuggestions(graph, [{ ...detail, clear: true }, example, link("b", "d"), link("d", "b")]), [detail, example]);
	assert.deepEqual(validSuggestions(graph, [detail, link("a", "b")]), []);
	assert.equal(projectReviews(graph, [run(example, detail, link("d", "a", "Inhalt von"))]).relations?.length, 3);
});
