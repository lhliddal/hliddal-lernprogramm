import assert from "node:assert/strict";
import { test } from "node:test";
import type { GraphNode, Position } from "../src/core/contracts.ts";
import { graphLayout, layoutGeometry } from "../src/core/graph-layout.ts";
import { settleGraphLayout } from "../src/core/layout-settle.ts";

const createdAt = "2026-09-13T00:00:00.000Z";
const node = (id: string): GraphNode => ({
	id, name: id, statement: id, aliases: [], createdAt, provenance: [],
});
const edge = (from: string, to: string) => ({ from, to });
const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y);
const topic = (id: string, subjectId: string, members: string[]) => ({
	id, subjectId, members, label: id, parent: "Systeme › Modellierung", topic: true as const,
});

test("nested topics stay distinct despite cross-subject links, including a complete joint argument", async () => {
	const graph = {
		nodes: ["a", "b", "c", "d", "e", "f", "g", "arg_bc"].map(node),
		clusters: [topic("one", "s", ["a", "b", "c"]), topic("two", "s", ["d", "e"]), topic("three", "t", ["f", "g"])],
		edges: [edge("a", "b"), edge("b", "arg_bc"), edge("f", "arg_bc"), edge("arg_bc", "c"), edge("a", "e"), edge("e", "f")],
		impLinks: [{ id: "arg_bc", premises: ["b", "f"], conclusion: "c" }],
	};
	const p = await graphLayout(graph);
	assert.deepEqual(p, await graphLayout(graph));
	assert.equal(p.size, graph.nodes.length);
	for (const { id } of graph.nodes) assert.ok(Number.isFinite(p.get(id)?.x) && Number.isFinite(p.get(id)?.y));
	const separation = (a: string, b: string) => distance(p.get(a)!, p.get(b)!);
	assert.ok(separation("a", "b") < separation("a", "e"));
	assert.ok(separation("a", "e") < separation("e", "f"));
	assert.ok(separation("arg_bc", "c") < separation("arg_bc", "f"));
});

test("splitting a subject across files and chats does not change its geometry", async () => {
	const graph = {
		nodes: ["a", "b", "c"].map(node), edges: [edge("a", "b")], impLinks: [],
		clusters: [{ id: "src_one", subjectId: "s", label: null, members: ["a", "b", "c"] }],
	};
	assert.deepEqual(await graphLayout(graph), await graphLayout({ ...graph, clusters: [
		{ ...graph.clusters[0]!, members: ["a"] },
		{ ...graph.clusters[0]!, id: "chat", members: ["b", "c"] },
	] }));
});

test("partial legacy coordinates are discarded, then the saved map is reused exactly", async () => {
	const graph = {
		nodes: ["a", "b", "loose"].map(node), edges: [edge("a", "b")], impLinks: [],
		clusters: [topic("one", "s", ["a", "b"])],
	};
	const seed = new Map([["a", { x: 400, y: -300 }], ["b", { x: NaN, y: 1 }]]);
	const placed = await graphLayout(graph, seed);
	assert.notDeepEqual(placed.get("a"), seed.get("a"));
	assert.equal(placed.size, graph.nodes.length);
	for (const { x, y } of placed.values()) assert.ok(Number.isFinite(x) && Number.isFinite(y));
	assert.deepEqual(placed, await graphLayout(graph, seed));
	assert.deepEqual(placed, await graphLayout(graph, placed));
});

test("growth recomputes all points independent of previous anchors and import order", async () => {
	const graph = {
		nodes: ["a", "b", "c", "d", "e", "arg_bc", "loose"].map(node),
		clusters: [topic("one", "s", ["a"]), topic("two", "t", ["b", "c", "d", "e", "loose"])],
		edges: [edge("b", "arg_bc"), edge("c", "arg_bc"), edge("arg_bc", "d"), edge("d", "e"), edge("e", "a")],
		impLinks: [{ id: "arg_bc", premises: ["b", "c"], conclusion: "d" }],
	};
	const previous = new Map([["a", { x: -400, y: 0 }], ["b", { x: 400, y: 0 }], ["gone", { x: 0, y: 0 }]]);
	const p = await graphLayout(graph, previous);
	assert.deepEqual(p, await graphLayout(graph));
	assert.equal(p.has("gone"), false);
	for (const id of ["c", "d", "e", "arg_bc", "loose"]) {
		assert.ok(distance(p.get(id)!, p.get("b")!) < 200, id);
	}
	assert.equal(new Set([...p.values()].map(({ x, y }) => x + "," + y)).size, graph.nodes.length);
	assert.deepEqual(await graphLayout(graph, p), p);
	const reordered = {
		...graph, nodes: graph.nodes.toReversed(), edges: graph.edges.toReversed(),
		clusters: graph.clusters.toReversed().map(c => ({ ...c, members: c.members.toReversed() })),
	};
	assert.deepEqual(await graphLayout(reordered, previous), p);
	assert.deepEqual(layoutGeometry(reordered), layoutGeometry(graph));
});

test("new subjects enter the same simulation as existing subjects", async () => {
	const old = new Map([["a", { x: 25, y: 80 }], ["b", { x: 40, y: 100 }]]);
	const fresh = {
		nodes: ["c", "d", "e"].map(node), edges: [edge("c", "d")], impLinks: [],
		clusters: [topic("two", "t", ["c", "d"]), topic("three", "t", ["e"])],
	};
	const graph = {
		...fresh, nodes: [node("a"), node("b"), ...fresh.nodes], edges: [...fresh.edges, edge("b", "c")],
		clusters: [topic("one", "s", ["a", "b"]), ...fresh.clusters],
	};
	const full = await graphLayout(graph, old);
	assert.deepEqual(full, await graphLayout(graph));
	assert.notDeepEqual(full.get("a"), old.get("a"));
	assert.notDeepEqual(full, await graphLayout({ ...graph, edges: fresh.edges }));
});

test("server settles only live nodes and multi-premise junctions, rejecting a stale write after an intervening drag", async () => {
	const written: Record<string, Position>[] = [];
	let previous: Record<string, Position> = {};
	const store = {
		readNodes: () => ["a", "b", "c", "d", "a"].map(node),
		readChains: () => [
			{ id: "arg_ab", premises: ["a"], conclusion: "b", provenance: [], createdAt },
			{ id: "arg_bcd", premises: ["b", "c"], conclusion: "d", provenance: [], createdAt },
		],
		readPositions: () => previous,
		writePositions: (p: Record<string, Position>) => void written.push(p),
	};
	await settleGraphLayout({ ...store, readNodes: () => [] });
	assert.equal(written.length, 0);
	await settleGraphLayout(store);
	assert.deepEqual(Object.keys(written[0]!).sort(), ["a", "arg_bcd", "b", "c", "d"]);
	const pending = settleGraphLayout(store);
	previous = { a: { x: 1, y: 20 } };
	await pending;
	assert.equal(written.length, 1);
});

test("cache identity follows projected geometry", () => {
	const graph = {
		nodes: ["a", "b", "c", "d", "e"].map(node), impLinks: [],
		clusters: [topic("left", "s", ["a", "b", "c"]), topic("right", "t", ["d", "e"])],
		edges: [edge("a", "b"), edge("d", "e")],
	};
	const saved = layoutGeometry(graph);
	const equivalent = { ...graph, edges: [edge("b", "a"), edge("d", "e")] };
	assert.deepEqual(layoutGeometry(equivalent), saved);
	const basis = { from: "a", to: "b", relation: "Voraussetzung für" as const };
	assert.deepEqual(layoutGeometry({ ...graph, edges: [...graph.edges, basis] }), saved);
	assert.deepEqual(layoutGeometry({ ...graph, edges: [basis, edge("d", "e")] }), saved);
	const mixed = layoutGeometry({ ...graph, edges: [{ ...basis, relation: "Verwandt mit" }, edge("d", "e")] });
	assert.deepEqual(mixed[1], [{ from: "a", to: "b", count: 1 }, { from: "d", to: "e", count: 0.5 }]);
	assert.notDeepEqual(mixed, saved);
	const local = { ...graph, edges: [...graph.edges, edge("b", "c")] };
	assert.notDeepEqual(layoutGeometry(local), saved);
	assert.notDeepEqual(layoutGeometry({ ...graph, clusters: [] }), saved);
});

test("shared statements settle once, independently of subject order", async () => {
	const graph = { nodes: ["a", "b", "x"].map(node), edges: [], impLinks: [],
		clusters: [topic("alpha", "A", ["a", "x"]), topic("beta", "B", ["x", "b"])] };
	const reversed = { ...graph, clusters: graph.clusters.toReversed() };
	const positions = await graphLayout(graph);
	assert.equal(positions.size, 3);
	assert.deepEqual(positions, await graphLayout(reversed));
	assert.deepEqual(layoutGeometry(graph), layoutGeometry(reversed));
	assert.notDeepEqual(layoutGeometry(graph), layoutGeometry({ ...graph, clusters: graph.clusters.slice(1) }));
});

test("details stay close to their method while examples share the owner's position", async () => {
	const positions = await graphLayout({
		nodes: ["a", "b", "c", "d"].map(node), clusters: [], impLinks: [],
		edges: [
			{ from: "b", to: "a", relation: "Detail von" },
			{ from: "c", to: "a", relation: "Detail von" },
			{ from: "d", to: "b", relation: "Inhalt von" },
		],
	});
	assert.deepEqual(positions.get("d"), positions.get("b"));
	assert.ok(distance(positions.get("b")!, positions.get("c")!) > distance(positions.get("a")!, positions.get("b")!));
});

test("shared evidence attracts sibling details without adding a visible connection", async () => {
	const graph = {
		nodes: ["a", "b", "c", "d", "e"].map(node), clusters: [], impLinks: [],
		edges: ["b", "c", "d"].map(from => ({ from, to: "a", relation: "Detail von" as const })),
	};
	const shared = { ...graph, edges: [...graph.edges, edge("b", "e"), edge("c", "e")] };
	const different = { ...graph, edges: [...graph.edges, edge("b", "e"), edge("d", "e")] };
	assert.notDeepEqual(layoutGeometry(shared), layoutGeometry(different));
	const p = await graphLayout(shared);
	assert.deepEqual(p, await graphLayout({ ...shared, edges: shared.edges.toReversed() }));
	assert.ok(distance(p.get("b")!, p.get("c")!) < distance(p.get("b")!, p.get("d")!));
});
