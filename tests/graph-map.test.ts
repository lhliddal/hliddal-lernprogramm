import assert from "node:assert/strict";
import { test } from "node:test";
import { graphMap, mapScale, MAP_ZOOM, prepareSplits } from "../src/core/graph-map.ts";

const nodes = (...ids: string[]) => ids.map(id => ({ id, name: id }));
const subject = { subjectId: "s", subjectTitle: "Regelung", topic: true as const };
const clusters = [
	{ ...subject, id: "1", label: "Bode", parent: "Analyse › Frequenzgang", members: ["a", "arg_a", "d"] },
	{ ...subject, id: "2", label: "Nyquist", parent: "analyse", members: ["b"] },
	{ subjectId: "t", subjectTitle: "Signale", id: "3", label: "Skript.pdf", members: ["c"] },
	{ subjectId: "t", subjectTitle: "Signale", id: "4", label: "Beispiele", members: ["e"] },
	{ id: "5", label: "Neue Sitzung", members: ["f"] },
];

test("all nested groups guide placement but only subjects and main topics have headings", () => {
	const map = graphMap({ nodes: nodes("a", "b", "c", "e", "f", "arg_a"), edges: [], clusters });
	const parents = (id: string) => map.nodes.find(n => n.id === id)!.parents;
	assert.deepEqual(parents("a").map(c => c.data.label), ["Bode", "Frequenzgang", "Analyse", "Regelung"]);
	assert.deepEqual(parents("a").map(c => c.data.labelDepth), [undefined, undefined, 1, 0]);
	assert.equal(parents("a")[2], parents("b")[1]);
	assert.deepEqual(parents("a")[2]!.data.members, ["a", "b"]);
	assert.equal(parents("c")[0], parents("e")[0]);
	assert.equal(parents("f").length, 0);
	assert.equal(map.nodes.some(n => n.id === "arg_a"), false);
	const close = mapScale(10);
	assert.deepEqual(map.combos.filter(c => close.labelOpacity(c.data)).map(c => c.data.label),
		["Regelung", "Analyse", "Signale"]);
});

test("focus follows only the selected statement's own links and filtering keeps joint evidence intact", () => {
	const graph = {
		nodes: nodes("a", "b", "c", "d", "e", "f", "arg_a"),
		edges: [
			{ from: "a", to: "arg_a" }, { from: "b", to: "arg_a" }, { from: "arg_a", to: "d" },
			{ from: "c", to: "a", relation: "Analogie zu" }, { from: "d", to: "c" },
		],
		clusters,
	} as const;
	const map = graphMap(graph);
	const focus = map.focus(new Set(["a"]));
	assert.deepEqual(focus.members, new Set(["a", "d", "c"]));
	assert.equal(focus.links.length, 2);
	assert.ok(focus.links.every(link => map.edges.includes(link)));
	assert.deepEqual(map.focus(new Set(["d"])).members, new Set(["a", "b", "c", "d"]));
	assert.deepEqual(map.focus(new Set(["e"])).members, new Set(["e"]));
	const filtered = graphMap(graph, new Set(["a", "arg_a", "d"]));
	assert.deepEqual(filtered.nodes.map(n => n.id), ["a", "d"]);
	assert.equal(filtered.edges.length, 0);
	assert.equal(filtered.bases.size, 0);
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
	const scale = mapScale(4.5);
	const basis = map.nodes[0]!.data, detail = map.nodes[2]!.data;
	assert.ok(scale.labelOpacity(basis) > scale.labelOpacity(detail));
	assert.equal(mapScale(8).labelOpacity(detail), 1);
	assert.ok(scale.split(basis, 20) > scale.split(detail, 20));
	const point = (data: typeof basis) => scale.point({ data, mass: 1, split: 1 });
	assert.ok(point(basis).radius > point(detail).radius);
	assert.ok(point(basis).opacity > point(detail).opacity);
});

test("roads reveal local detail before close-up points, including coincident points at maximum zoom", () => {
	const far = mapScale(1), close = mapScale(MAP_ZOOM.statements), near = mapScale(MAP_ZOOM.max);
	assert.deepEqual([far.level, mapScale(MAP_ZOOM.topics).level, close.level], [0, 1, 2]);
	assert.ok(far.road(4).opacity > far.road(1).opacity);
	assert.ok(far.road(4).width > far.road(1).width);
	assert.ok(close.road(1).opacity > far.road(1).opacity);
	const data = { label: "Detail", weight: 0 };
	assert.equal(far.split(data, 0), 0);
	assert.equal(near.split(data, 0), 1);
	assert.equal(near.point({ data, split: 1, mass: 1 }).opacity, 1);
	assert.equal(near.labelOpacity(data), 1);
});

test("folding prefers the named general case, requires the same leaf and resolves parents before children", () => {
	const map = graphMap({
		nodes: nodes("a", "b", "c", "d", "e", "f"),
		edges: [
			{ from: "a", to: "b", relation: "Spezialfall von" },
			{ from: "a", to: "c", relation: "Anwendung von" },
			{ from: "a", to: "d", relation: "Analogie zu" },
			{ from: "a", to: "e" }, { from: "f", to: "d" },
		],
		clusters: [
			{ ...subject, id: "1", label: "Teil 1", parent: "Analyse", members: ["a", "b", "c", "d"] },
			{ ...subject, id: "2", label: "Teil 2", parent: "Analyse", members: ["e", "f"] },
		],
	});
	assert.deepEqual(map.bases, new Map([["a", "b"]]));
	const folded = map.focus(new Set(["a", "b"]));
	assert.ok(!folded.links.some(link => link.from === "a" && link.to === "b"));
	assert.ok(folded.members.has("c"));
	type Point = { id: string; parent?: Point };
	const points: Point[] = map.nodes.map(n => ({ id: n.id }));
	const ordered = prepareSplits({ nodes: points, bases: map.bases });
	assert.equal(ordered[0], points[1]);
	assert.equal(ordered[1]!.parent, points[1]);
	const cycle = prepareSplits({ nodes: points, bases: new Map([["a", "b"], ["b", "a"]]) });
	assert.equal(cycle.length, points.length);
	assert.equal(cycle[0]!.parent, undefined);
});

test("details emerge after the knowledge view and inline formulas never get a separate point", () => {
	const graph = {
		nodes: nodes("method", "variant", "formula", "other"), clusters: [],
		edges: [
			{ from: "variant", to: "method", relation: "Detail von" as const },
			{ from: "formula", to: "variant", relation: "Inhalt von" as const },
			{ from: "formula", to: "other" },
		],
	};
	const map = graphMap(graph);
	const detail = map.nodes[1]!.data, inline = map.nodes[2]!.data;
	assert.deepEqual(map.focus(new Set(["variant"])).members, new Set(["method", "variant"]));
	assert.ok(map.focus(new Set(["method"])).members.has("other"));
	assert.equal(mapScale(MAP_ZOOM.statements).split(detail, 1000), 0);
	assert.equal(mapScale(MAP_ZOOM.detailStart).split({ ...detail, weight: 1 }, 1000), 0);
	const middle = mapScale(Math.sqrt(MAP_ZOOM.detailStart * MAP_ZOOM.details));
	assert.ok(middle.split(detail, 200) > middle.split(detail, 30));
	assert.ok(middle.split({ ...detail, weight: 1 }, 140) > middle.split(detail, 140));
	assert.equal(mapScale(MAP_ZOOM.details).split(detail, 1), 0);
	assert.equal(mapScale(MAP_ZOOM.max).split(detail, 1), 1);
	assert.equal(mapScale(MAP_ZOOM.details).level, 3);
	assert.equal(mapScale(MAP_ZOOM.max).split(inline, 1000), 0);
	assert.equal(mapScale(MAP_ZOOM.max).labelOpacity(inline), 0);
	assert.equal(graphMap(graph, new Set(["variant"])).bases.size, 0);
});
