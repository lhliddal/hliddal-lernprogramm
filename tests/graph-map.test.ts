import assert from "node:assert/strict";
import { test } from "node:test";
import { graphMap } from "../components/graph-map.ts";
import { graphHierarchy } from "../src/core/graph-hierarchy.ts";

const nodes = (...ids: string[]) => ids.map(id => ({ id, name: id }));
const subject = { subjectId: "s", subjectTitle: "Regelung", topic: true as const };
const clusters = [
	{ ...subject, id: "1", label: "Bode", parent: "Analyse › Frequenzgang", members: ["a", "arg_a", "d"] },
	{ ...subject, id: "2", label: "Nyquist", parent: "analyse", members: ["b"] },
	{ subjectId: "t", subjectTitle: "Signale", id: "3", label: "Skript.pdf", members: ["c"] },
	{ subjectId: "t", subjectTitle: "Signale", id: "4", label: "Beispiele", members: ["e"] },
	{ id: "5", label: "Neue Sitzung", members: ["f"] },
];

test("nested combos share subject and parent paths, excluding sources and technical junctions", () => {
	const ids = new Set(["a", "b", "c", "e", "f", "arg_a"]);
	const { layers, combos, membership } = graphHierarchy(clusters, ids);
	assert.equal(layers.length, 4);
	assert.equal(combos.length, 6);
	const parent = combos.find(c => c.data.label === "Analyse")!;
	assert.deepEqual(parent.data.members, ["a", "b"]);
	assert.equal(parent.combo, "subject:s");
	assert.equal(combos.find(c => c.id === "2")?.combo, parent.id);
	assert.equal(membership.has("f"), false);
	for (const layer of layers) {
		assert.equal(layer.size, 4);
		assert.equal(layer.get("c"), layer.get("e"));
		assert.equal(layer.get("c"), "subject:t");
	}
	assert.equal(layers[1]!.get("a"), layers[1]!.get("b"));
	assert.notEqual(layers[2]!.get("a"), layers[2]!.get("b"));
	assert.equal(layers[2]!.get("b"), layers[3]!.get("b"));
	assert.equal(layers[3]!.get("a"), "1");
});

test("zoom retains one edge for unsplit branches and focus replaces aggregates with complete evidence", () => {
	const argument = [{ from: "a", to: "arg_a" }, { from: "b", to: "arg_a" }, { from: "arg_a", to: "c" }];
	const graph = {
		nodes: nodes("a", "b", "c", "d", "e", "f", "arg_a"),
		edges: [...argument, { from: "b", to: "c" }, { from: "e", to: "f" }],
		clusters,
	};
	const map = graphMap(graph);
	const junction = map.nodes.find(n => n.id === "arg_a")!;
	assert.equal(junction.combo, "subject:t");
	assert.equal(junction.data.weight, 0);
	assert.deepEqual(map.edges.filter(e => e.data.edge).map(e => e.data.crossTopic), [true, true, true, true, false]);
	const overview = map.frame(1);
	const visible = map.edges.filter(e => overview.edges.get(e.id)! > 0);
	assert.equal(visible.length, 1);
	assert.equal(visible[0]!.data.count, 2);
	assert.deepEqual(map.frame(1, null, 3).edges, overview.edges, "label preferences do not change connections");
	const samePair = map.edges.filter(e => e.source === "2" && e.target === "subject:t");
	assert.equal(samePair.length, 1);
	assert.equal(map.frame(1.65 ** 2.5).edges.get(samePair[0]!.id), 1);
	for (const scale of [0.2, 1, 2, 4, 8]) {
		const focus = map.frame(scale, "a");
		assert.deepEqual(focus.members, new Set(["a", "b", "arg_a", "c"]));
		assert.deepEqual(map.edges.filter(e => focus.edges.get(e.id)).map(e => e.data.edge), argument);
		for (const id of ["a", "b", "c"]) assert.deepEqual(focus.nodes.get(id), { opacity: 1, label: 1 });
	}
	assert.equal([...map.frame(8).edges.values()].filter(Boolean).length, graph.edges.length);
	const filtered = graphMap(graph, new Set(["a", "arg_a", "c"]));
	assert.equal(filtered.edges.length, 0);
	assert.deepEqual(filtered.nodes.map(n => n.id), ["a", "c"]);
});

test("prerequisites receive downstream credit independently of filters, comparisons and cycles", () => {
	const graph = {
		nodes: nodes("a", "b", "c", "d", "e", "f"),
		edges: [
			{ from: "a", to: "b" },
			{ from: "c", to: "b", relation: "Anwendung von" },
			{ from: "a", to: "b", relation: "Voraussetzung für" },
			{ from: "c", to: "a", relation: "Analogie zu" },
			{ from: "e", to: "f" }, { from: "f", to: "e" },
		],
		clusters,
	} as const;
	const map = graphMap(graph);
	const weights = Object.fromEntries(map.nodes.map(n => [n.id, n.data.weight]));
	assert.ok(weights.a! > weights.b! && weights.b! > 0);
	assert.equal(weights.c, 0);
	assert.ok(weights.e! > 0 && weights.e! < 1);
	assert.equal(weights.e, weights.f);
	assert.equal(graphMap(graph, new Set(["a"])).nodes[0]!.data.weight, weights.a);
	const approaching = map.frame(1.65 ** 3.5);
	assert.ok(approaching.nodes.get("a")!.label > approaching.nodes.get("c")!.label);
	assert.equal(map.frame(8).nodes.get("c")!.label, 1);
});

test("a search with a single matching branch reaches statements immediately", () => {
	const map = graphMap({ nodes: nodes("a", "d"), edges: [{ from: "a", to: "d" }], clusters });
	const fit = map.frame(1);
	assert.equal(fit.level, map.depth);
	assert.equal(fit.nodes.get("d")!.label, 1);
	assert.equal(fit.edges.get(map.edges[0]!.id), 1);
});
