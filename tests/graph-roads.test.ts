import assert from "node:assert/strict";
import { test } from "node:test";
import { detailBranch, prepareRoads, projectBranch, routeExit } from "../components/graph-roads.ts";
import { graphMap } from "../src/core/graph-map.ts";

const topic = (subjectId: string, id: string, members: string[]) => ({ subjectId, id, label: id, members, topic: true as const });
const edge = (from: string, to: string) => ({ from, to });
const nodes = (...ids: string[]) => ids.map(id => ({ id, name: id }));

test("a route shares successive stretches without adding neighbours and exits on the same trunk either way", () => {
	const graph = graphMap({
		nodes: nodes("a", "b", "c", "x", "y", "z"),
		clusters: [topic("A", "first", ["a", "b"]), topic("A", "second", ["c"]), topic("B", "third", ["x", "y", "z"])],
		edges: [edge("a", "x"), edge("x", "a"), edge("b", "y"), edge("c", "z")],
	});
	const points = new Map(graph.nodes.map((n, i) => [n.id, { ...n, x: i < 3 ? 0 : 800, y: (i % 3) * 20 }]));
	const { routes, segments } = prepareRoads(graph.edges, points);
	const focus = graph.focus(new Set(["a"]));
	assert.deepEqual(focus.members, new Set(["a", "x"]));
	const route = routes.get(focus.links[0]!)!;
	assert.deepEqual(route.parts.map(part => part.count), [2, 3, 4, 2]);
	assert.equal(segments.filter(part => part.count === 4).length, 1);
	const view = { u: 0, v: 0, z: 1, zoom: 1 };
	for (const [source, sign] of [["a", -1], ["x", 1]] as const) {
		const exit = routeExit(route, points.get(source)!, view, x => sign * (x - 400) > 0)!;
		assert.equal(exit.part, route.parts[2]);
		assert.ok(Math.abs(exit.x - 400) < 0.01);
	}
});

test("short links stay direct within a topic, long parallel links can share a stretch", () => {
	const graph = graphMap({
		nodes: nodes("a", "b", "c", "d"),
		clusters: [topic("A", "first", ["a", "b", "c", "d"])],
		edges: [edge("a", "b"), edge("a", "c"), edge("b", "d")],
	});
	const points = new Map(graph.nodes.map((n, i) => [n.id, { ...n, x: i < 2 ? 0 : 200, y: (i % 2) * 20 }]));
	const { routes } = prepareRoads(graph.edges, points);
	const [short, first, second] = graph.edges.map(e => routes.get(e)!);
	assert.equal(short!.parts.length, 1);
	assert.equal(first!.parts.length, 3);
	assert.equal(first!.parts[1], second!.parts[1]);
});

test("a shared point joins the corridor in its endpoint's topic without duplicating the route", () => {
	const graph = graphMap({
		nodes: nodes("x", "b", "c", "d"),
		clusters: [topic("A", "first", ["x"]), topic("B", "second", ["x", "b", "c", "d"])],
		edges: [edge("x", "c"), edge("b", "d")],
	});
	const points = new Map(graph.nodes.map((n, i) => [n.id, { ...n, x: i < 2 ? 0 : 200, y: (i % 2) * 20 }]));
	const { routes } = prepareRoads(graph.edges, points);
	const [first, second] = [...routes.values()];
	assert.equal(routes.size, 2);
	assert.equal(first!.parts[1]!.count, 2);
	assert.equal(first!.parts[1], second!.parts[1]);
	assert.equal(graph.focus(new Set(["x"])).links.length, 1);
});

test("a detail follows its growing edge away from nearby points and ends at its layout position", () => {
	const parent = { x: 0, y: 0, u: 0, v: 0 }, child = { x: 100, y: 0 };
	const near = { x: 50, y: 20, data: { label: "near", weight: 1 } };
	const branch = detailBranch(parent, child, [near]);
	assert.ok(branch.bend < 0);
	assert.equal(detailBranch(parent, child, [near, { ...near, y: -20 }]).bend, 0);
	const tip = { u: 100, v: 0 };
	projectBranch(branch, parent, tip, 0.5);
	assert.equal(tip.u, 50);
	assert.ok(tip.v < 0);
	const halfway = tip.v;
	tip.u = 100;
	tip.v = 0;
	projectBranch(branch, parent, tip, 1);
	assert.deepEqual(tip, { u: 100, v: 0 });
	assert.equal(branch.v! / 2, halfway);
});
