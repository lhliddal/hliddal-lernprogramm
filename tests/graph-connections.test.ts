import assert from "node:assert/strict";
import { test } from "node:test";
import { graphConnections } from "../components/graph-connections.ts";

const argument = [
	{ from: "arg_1", to: "c" },
	{ from: "a", to: "arg_1" },
	{ from: "b", to: "arg_1" },
];
const relation = { from: "d", to: "a", relation: "Analogie zu" } as const;

test("focus highlights the whole argument and incident relations, never links between neighbours", () => {
	const unrelated = { from: "b", to: "d" };
	const graph = graphConnections([...argument, relation, unrelated], null);
	const focus = graph.focus("a");
	assert.deepEqual(focus.members, new Set(["a", "arg_1", "b", "c", "d"]));
	assert.equal(focus.edges.size, 4);
	for (const edge of [...argument, relation]) assert.ok(focus.edges.has(edge));
	assert.deepEqual(graph.focus("c").edges, new Set(argument));
	assert.deepEqual(graph.focus("isolated").members, new Set(["isolated"]));
});

test("hiding any premise, junction or conclusion removes the entire argument at every level", () => {
	for (const hidden of ["b", "arg_1", "c"]) {
		const visible = new Set(["a", "arg_1", "b", "c", "d"]);
		visible.delete(hidden);
		const graph = graphConnections([...argument, relation], visible);
		assert.deepEqual(graph.edges, [relation]);
		assert.deepEqual(graph.focus("a").members, new Set(["a", "d"]));
		assert.deepEqual(graph.project(new Map([["a", "A"], ["d", "D"]])), [{ from: "A", to: "D", count: 1 }]);
	}
});

test("zoom counts a group pair once per argument, with no loops or co-premise links", () => {
	const graph = graphConnections([...argument, { from: "c", to: "a" }], null);
	const groups = new Map([["a", "A"], ["b", "A"], ["c", "C"]]);
	assert.deepEqual(graph.project(groups), [{ from: "A", to: "C", count: 2 }]);
	groups.delete("b");
	assert.deepEqual(graph.project(groups), [{ from: "A", to: "C", count: 1 }]);
	groups.set("b", "C");
	assert.deepEqual(graph.project(groups), [{ from: "A", to: "C", count: 2 }]);
});
