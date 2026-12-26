import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { displayCostTotals, graphVisibleIds, isNodeVisible, renameSourcePatch } from "../components/graph-view.tsx";
import { graphFolderVisibleIds, type GraphNode, type SourceOrganization } from "../src/core/index.ts";
import { deriveView } from "../src/core/graph.ts";

const node = {
	name: "Money multiplier",
	statement: "The maximum ratio of broad money a bank can create from each unit of base money.",
};

it("matches names and statements case-insensitively and ignores blank filters", () => {
	for (const query of ["", "   ", "money MULTIPLIER", "MAXIMUM ratio"]) {
		assert.equal(isNodeVisible(node, query), true, query);
	}
	assert.equal(isNodeVisible(node, " velocity"), false);
	assert.ok(isNodeVisible({ ...node, aliases: ["Geldschöpfungsmultiplikator"] }, "Geldschöpfung"));
});

it("search and folder filters keep joint arguments complete, separately and together", () => {
	const prop = (id: string, name: string): GraphNode => ({
		id, name, statement: name, aliases: [], createdAt: "now", provenance: [],
	});
	const propositions = [prop("p1", "Physics premise"), prop("p2", "Physics evidence"), prop("c", "Physics outcome")];
	// Only the first premise matches 'premise'; only the conclusion matches 'outcome'.
	const view = deriveView({ nodes: propositions, chains: [{ id: "arg_test", premises: ["p1", "p2"], conclusion: "c", createdAt: "now", provenance: [] }] });
	const organization: SourceOrganization = {
		version: 1, folders: [{ id: "f", name: "Folder", parentId: null, createdAt: "now" }], placements: { chat: { folderId: "f" } },
	};
	const folder = graphFolderVisibleIds({ organization, selected: new Set(["f"]), listed: new Set(["f"]),
		propositionIds: ["p1", "p2", "c"], nodeSources: { p1: ["chat"], p2: ["chat"], c: ["chat"] }, impLinks: view.impLinks });
	const edges = (ids: Set<string>) => view.edges.filter(({ from, to }) => ids.has(from) && ids.has(to));
	for (const [query, visible] of [["premise", "p1"], ["outcome", "c"]] as const) {
		assert.deepEqual([...graphVisibleIds(view, query, null)], [visible]);
		const result = graphVisibleIds(view, query, folder);
		assert.deepEqual([...result], [visible]);
		assert.deepEqual(edges(result), []);
	}
	assert.deepEqual(edges(graphVisibleIds(view, "Physics", folder)), view.edges);
	assert.deepEqual([...graphVisibleIds(view, "", new Set(["p1", "arg_test"]))], ["p1"]);
	for (const prop of propositions) prop.aliases = ["Bewegungslehre"];
	assert.deepEqual(edges(graphVisibleIds(view, "Bewegungslehre", null)), view.edges);
	const withTitle = { ...view, clusters: [{ id: "chat", label: "Mechanik", subjectTitle: "Naturkunde", parent: "Dynamik", members: ["p1", "p2", "c", "arg_test"] }] };
	for (const query of ["mechanik", "Dynamik", "naturkunde"]) assert.deepEqual(edges(graphVisibleIds(withTitle, query, folder)), view.edges);
	assert.deepEqual([...graphVisibleIds(withTitle, "Mechanik", new Set(["p1", "arg_test"]))], ["p1"]);
});

it("searches original source names and renamed files independently of topics", () => {
	const nodes = ["a", "b"].map(id => ({ id, name: id, statement: id, aliases: [], createdAt: "now", provenance: [] }));
	const graph = {
		nodes, impLinks: [],
		clusters: [{ id: "topic", topic: true as const, label: "Raum", members: ["a", "b"] }],
		sessions: { chat: "Lineare Algebra" }, fileSources: { book: "/tmp/linalg.pdf" },
		nodeSessions: { a: ["chat", "book"], b: ["book"] },
	};
	assert.deepEqual([...graphVisibleIds(graph, "Algebra", null)], ["a"]);
	assert.deepEqual([...graphVisibleIds(graph, "linalg", null)], ["a", "b"]);
	assert.deepEqual([...graphVisibleIds(graph, "Skript", new Set(["b"]), { book: { name: "Skript", folderId: null } })], ["b"]);
	assert.deepEqual([...graphVisibleIds(graph, "Raum", null)], ["a", "b"]);
});

describe("displayCostTotals (naming-free cost fold)", () => {
	const stage = (dollars: number, unpricedRuns = 0) => ({
		runs: dollars > 0 ? 1 : 0,
		dollars,
		unpricedRuns,
		tokens: {
			inputTokens: 0,
			outputTokens: 0,
			cacheReadTokens: 0,
			cacheWriteTokens: 0,
			reasoningTokens: 0,
		},
	});
	const costs = {
		stages: {
			extraction: stage(1.25, 1),
			audit: stage(0.75),
			naming: stage(9.99, 2), // dead channel — must never reach the display
		},
	} as const;

	it("sums the live stages only — the dead namer's spend is invisible", () => {
		assert.equal(displayCostTotals(costs).totalDollars, 2);
	});

	it("unpriced counts fold the same two stages", () => {
		assert.equal(displayCostTotals(costs).unpricedRuns, 1);
	});
});

// Renames change search labels in place without replacing the snapshot.
const snapshot = (): {
	sessions: Record<string, string>;
	fileSources: Record<string, string>;
	clusters: { id: string; label: string | null; members: string[] }[];
	nodes: { id: string }[];
	edges: never[];
	nodeSessions: Record<string, string[]>;
	nodeObservations: Record<string, Record<string, string>>;
} => ({
	sessions: { chat_a: "Old title", seedplan: "Orbital mechanics" },
	fileSources: {},
	clusters: [
		{ id: "chat_a", label: "Old title", members: ["n1"] },
		{ id: "chat_b", label: null, members: ["n2"] },
	],
	nodes: [{ id: "n1" }, { id: "n2" }],
	edges: [],
	nodeSessions: {},
	nodeObservations: {},
});

describe("renameSourcePatch (in-place, identity-preserving)", () => {
	it("writes the title into the sessions map and keeps EVERY object identity", () => {
		const snap = snapshot();
		const sessionsRef = snap.sessions;
		const clustersRef = snap.clusters;
		assert.ok(renameSourcePatch(snap, "chat", "chat_a", "New title"));
		// display state changed...
		assert.equal(snap.sessions.chat_a, "New title");
		// ...but nothing was rebuilt: same map, same array, same snapshot.
		// This is the contract that keeps the [snapshot]-keyed setData
		// feed from firing (and the pending drag commit from dying).
		assert.equal(snap.sessions, sessionsRef, "sessions map identity preserved");
		assert.equal(snap.clusters, clustersRef, "clusters array identity preserved");
		assert.equal(snap.clusters[0]!.label, "New title", "review previews and search use the new source label");
	});

	it("keeps approved topics independent of chat and file renames", () => {
		const snap = snapshot();
		Object.assign(snap.clusters[0]!, { reviewedTitle: true, label: "Schwingungen" });
		snap.fileSources.book = "buch.pdf";
		snap.clusters.push({ id: "book", label: "Buch", members: [] });
		assert.equal(renameSourcePatch(snap, "chat", "chat_a", "Versuch"), false);
		assert.equal(snap.sessions.chat_a, "Versuch");
		assert.equal(snap.clusters[0]!.label, "Schwingungen");
		assert.equal(renameSourcePatch(snap, "file", "book", "Skript"), true);
		const book = snap.clusters[2]!;
		assert.equal(book.label, "Skript");
		Object.assign(book, { reviewedTitle: true, label: "Resonanz" });
		assert.equal(renameSourcePatch(snap, "file", "book", "Kapitel 2"), false);
		assert.equal(book.label, "Resonanz");
		assert.equal(snap.fileSources.book, "buch.pdf");
		assert.equal(snap.sessions.book, undefined);
	});

	it("adds an unknown session id harmlessly (renames outside the graph)", () => {
		const snap = snapshot();
		renameSourcePatch(snap, "chat", "chat_other", "Some other chat");
		assert.equal(snap.sessions.chat_other, "Some other chat");
		assert.equal(snap.sessions.chat_a, "Old title");
	});
});
