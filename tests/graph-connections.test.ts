import assert from "node:assert/strict";
import { test } from "node:test";
import { graphConnections } from "../src/core/graph-connections.ts";

const argument = [
	{ from: "arg_1", to: "c" },
	{ from: "a", to: "arg_1" },
	{ from: "b", to: "arg_1" },
];
const relation = { from: "d", to: "a", relation: "Analogie zu" } as const;
const ids = new Set(["a", "arg_1", "b", "c", "d"]);

test("hiding any premise, junction or conclusion removes the entire argument at every level", () => {
	const groups = new Map([["a", "A"], ["b", "B"], ["c", "C"], ["d", "D"]]);
	for (const hidden of ["b", "arg_1", "c"]) {
		const visible = new Set(ids);
		visible.delete(hidden);
		const graph = graphConnections([...argument, relation], ids, visible);
		assert.deepEqual(graph.project(groups), [{ from: "A", to: "D", count: 1, related: 1 }]);
	}
});

test("projection counts a group pair once per argument, with no loops or co-premise links", () => {
	const graph = graphConnections([...argument, { from: "c", to: "a" }], ids);
	const groups = new Map([["a", "A"], ["b", "A"], ["c", "C"]]);
	const pair = { from: "A", to: "C", count: 2 };
	assert.deepEqual(graph.project(groups), [pair]);
	groups.delete("b");
	assert.deepEqual(graph.project(groups), [{ ...pair, count: 1 }]);
	groups.set("b", "C");
	assert.deepEqual(graph.project(groups), [pair]);
});

test("a joint argument and an explicit prerequisite share one attraction without losing the filtered prerequisite", () => {
	const edges = [...argument, { from: "a", to: "c", relation: "Voraussetzung für" as const },
		{ from: "c", to: "a", relation: "Verwandt mit" as const }];
	const groups = new Map([...ids].map(id => [id, id]));
	const links = [{ from: "a", to: "c", count: 1 }, { from: "b", to: "c", count: 1 }];
	assert.deepEqual(graphConnections(edges, ids).project(groups), links);
	assert.deepEqual(graphConnections(edges, ids, new Set(["a", "c"])).project(groups), links.slice(0, 1));
});

test("old and new symmetric associations collapse to one related connection", () => {
	const edges = [relation, { from: "a", to: "d", relation: "Verwandt mit" as const }];
	assert.deepEqual(graphConnections(edges, ids).project(new Map([...ids].map(id => [id, id]))),
		[{ from: "a", to: "d", count: 1, related: 1 }]);
});
