import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, it } from "node:test";
import type { ReviewStatus, ReviewSuggestion } from "../src/core/graph-review-types.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-review-"));
process.env.LH_DATA_DIR = root;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
fs.writeFileSync(process.env.LH_AUTH_FILE, "{}");
after(() => fs.rmSync(root, { force: true, recursive: true }));

const { stores: { graphStore, chatStore } } = await import("../src/server/stores.ts");
const { commitPositions } = await import("../src/server/commit-positions.ts");
const { graphReviewRequest } = await import("../src/server/graph-review.ts");
const { graphView, deleteGraphNode } = await import("../src/server/graph.ts");
const { GET, POST } = await import("../app/api/graph/review/route.ts");
const url = "http://localhost/api/graph/review";
const request = (body: object) => new Request(url, { method: "POST", body: JSON.stringify(body) });
const state = async (): Promise<ReviewStatus> => (await GET(new Request(url))).json();
const node = (id: string, chatId = "src_a") => ({
	id, name: id, statement: id === "n_b" ? "n_a" : id, aliases: [], createdAt: "now",
	provenance: [{ chatId, messageId: "m" }],
});
const suggestions: ReviewSuggestion[] = [
	{ kind: "merge", from: "n_b", into: "n_a", reason: "Gleiche Aussage" },
	{ kind: "derive", premises: ["n_a", "n_c"], conclusion: "n_d", reason: "Folgerung" },
	{ kind: "derive", premises: ["n_d"], conclusion: "n_a", reason: "Zyklus" },
];

beforeEach(async () => {
	const { job } = await state();
	if (job) await POST(request({ action: "dismiss", id: job.id }));
	fs.rmSync(path.join(root, "graph", "review-baseline.json"), { force: true });
	graphStore.writeReviews([]);
	graphStore.rewriteLedgers({ nodes: ["n_a", "n_b", "n_c", "n_d"].map(id => node(id)), chains: [] });
});

async function preview() {
	const response = await graphReviewRequest(request({ action: "start", level: "normal" }), async () => suggestions);
	assert.equal(response.status, 200);
	const { job } = await state();
	assert.ok(job);
	assert.equal(job.phase, "ready");
	assert.deepEqual(job.suggestions, suggestions.slice(0, 2));
	return job.id;
}

it("passes model and thinking overrides to one review and rejects malformed selections", async () => {
	const start = { action: "start", level: "normal" };
	assert.equal((await POST(request({ ...start, model: "fixture" }))).status, 400);
	assert.equal((await POST(request({ ...start, thinkingLevel: "invalid" }))).status, 400);
	const model = { provider: "fixture", id: "review-model" };
	const response = await graphReviewRequest(request({ ...start, model, thinkingLevel: "high" }), async options => {
		assert.deepEqual(options.model, model);
		assert.equal(options.thinkingLevel, "high");
		return [];
	});
	assert.equal(response.status, 200);
	const { job } = await state();
	assert.equal(job?.phase, "ready");
	await POST(request({ action: "dismiss", id: job!.id }));
	await graphReviewRequest(request(start), async options => {
		assert.equal(options.model, undefined);
		assert.equal(options.thinkingLevel, undefined);
		return [];
	});
	assert.equal((await state()).job?.phase, "ready");
});

it("applies only the confirmed preview, marks inferred links and undoes without overwriting newer extractions", async () => {
	const id = await preview();
	assert.deepEqual(graphStore.readReviews(), []);
	assert.equal((await POST(request({ action: "apply", id, indices: [99] }))).status, 400);
	graphStore.writePositions({ n_a: { x: 1, y: 1 } });
	assert.equal((await POST(request({ action: "apply", id, indices: [1], operations: [suggestions[0]] }))).status, 200);
	const snapshot = graphView();
	assert.equal(snapshot.propositions.length, 4);
	assert.equal(snapshot.edges.filter(e => e.inferred).length, 3);
	assert.equal(snapshot.chains[0]?.inferred, true);
	assert.equal(graphStore.readChains().length, 0);
	assert.ok(!JSON.stringify(graphStore.readReviews()).includes("Folgerung"));
	assert.equal((await state()).last?.id, id);
	graphStore.appendNode(node("n_new"));
	assert.equal((await POST(request({ action: "undo", id }))).status, 200);
	assert.equal(graphView().chains.length, 0);
	assert.equal(graphView().propositions.length, 5);
	assert.equal((await POST(request({ action: "undo", id }))).status, 409);
});

it("rejects stale previews and expands deletion only for the confirmed group", async () => {
	const id = await preview();
	graphStore.appendNode(node("n_new"));
	assert.equal((await POST(request({ action: "apply", id, indices: [0] }))).status, 409);
	await POST(request({ action: "dismiss", id }));
	const next = await preview();
	assert.equal((await POST(request({ action: "apply", id: next, indices: [0, 1] }))).status, 200);
	assert.deepEqual(graphView().propositions.find(n => n.id === "n_a")?.mergedIds, ["n_b"]);
	assert.equal(deleteGraphNode("n_a").ok, false);
	assert.equal(deleteGraphNode("n_a", ["n_new"]).ok, false);
	assert.equal(deleteGraphNode(graphView().chains[0]!.id).ok, true);
	assert.equal(graphView().chains.length, 0);
	assert.equal(deleteGraphNode("n_a", ["n_b"]).ok, true);
	assert.equal((await POST(request({ action: "undo", id: next }))).status, 200);
	assert.deepEqual(graphView().propositions.map(n => n.id), ["n_c", "n_d", "n_new"]);
});

it("limits deep evidence to tutor text, blocks duplicate starts and discards late results after cancellation", async () => {
	const chat = chatStore.createChat("Review");
	chatStore.saveMessages(chat.id, [
		{ role: "user", id: "u", content: "private", timestamp: 0 },
		{ role: "assistant", id: "m", content: [{ type: "thinking", thinking: "hidden" }, { type: "text", text: "visible" }], timestamp: 1 },
	] as never);
	graphStore.appendNode(node("n_tutor", chat.id));
	graphStore.appendNode({ ...node("n_user"), provenance: [{ chatId: chat.id, messageId: "u" }] });
	const evidence = Promise.withResolvers<unknown[]>();
	const pending = Promise.withResolvers<ReviewSuggestion[]>();
	const start = { action: "start", level: "deep" };
	let cancelled = false;
	await graphReviewRequest(request(start), async ({ signal, excerpt }) => {
		signal.addEventListener("abort", () => { cancelled = true; });
		evidence.resolve(await Promise.all([excerpt("n_tutor"), excerpt("n_user"), excerpt("n_a")]));
		return pending.promise;
	});
	assert.deepEqual(await evidence.promise, ["TEACHER [m] visible", undefined, undefined]);
	assert.equal((await POST(request(start))).status, 409);
	const id = (await state()).job!.id;
	await POST(request({ action: "cancel", id }));
	assert.ok(cancelled);
	pending.resolve(suggestions);
	assert.deepEqual(await state(), {});
});

it("reviews headings and names independently of source identity and reverts without moving the graph", async () => {
	graphStore.upsertSource({ id: "src_a", filePath: "notes/Original.pdf", importedAt: "now" });
	const raw = graphStore.readNodes();
	await commitPositions({ n_a: { x: 8, y: 9 } });
	const positions = graphStore.readPositions();
	const review = await graphReviewRequest(request({ action: "start", level: "normal" }), async ({ clusters }) => {
		assert.equal(clusters[0]?.label, "Original");
		return [
			{ kind: "rename", id: "n_a", name: "System Linearity", reason: "Präziser" },
			{ kind: "title", id: "src_a", name: "Linear Systems", reason: "Thema" },
			{ kind: "rename", id: "n_c", name: "Another Term", reason: "Nicht gewählt" },
		];
	});
	assert.equal(review.status, 200);
	const job = (await state()).job!;
	assert.equal(job.phase, "ready");
	assert.equal(graphView().clusters[0]?.label, "Original");
	assert.equal((await POST(request({ action: "apply", id: job.id, indices: [0, 1] }))).status, 200);
	const view = graphView();
	assert.equal(view.clusters[0]?.reviewedTitle, true);
	assert.equal(view.clusters[0]?.label, "Linear Systems");
	assert.equal(view.fileSources.src_a, "notes/Original.pdf");
	assert.equal(view.propositions[0]?.name, "System Linearity");
	assert.ok(view.propositions[0]?.aliases.includes("n_a"));
	assert.equal(view.propositions[2]?.name, "n_c");
	assert.deepEqual(graphStore.readNodes(), raw);
	assert.deepEqual(view.positions, positions);
	assert.equal((await POST(request({ action: "undo", id: job.id }))).status, 200);
	assert.equal(graphView().clusters[0]?.label, "Original");
	assert.deepEqual(graphView().propositions, raw);
	assert.deepEqual(graphStore.readPositions(), positions);
});

it("removes approved labels when the underlying source and its nodes disappear", () => {
	graphStore.writeReviews([{ id: "old", level: "normal", createdAt: "now", operations: [
		{ kind: "title", id: "src_a", name: "Old topic" },
		{ kind: "rename", id: "n_a", name: "Old term" },
	] }]);
	graphStore.rewriteLedgers({ nodes: [] });
	assert.deepEqual(graphStore.readReviews(), []);
});

it("previews a cross-chat topic, keeps source evidence and regroups on undo after deletion", async () => {
	const hybrid = { subject: "reg", selection: "auto", checks: "off", diagnosis: "active" } as const;
	const a = chatStore.createChat("Übung", undefined, hybrid);
	const b = chatStore.createChat("Prüfung", undefined, hybrid);
	const raw = ["a", "b", "c", "d"].map((id, i) => node(id, i % 2 ? a.id : b.id));
	graphStore.rewriteLedgers({ nodes: raw });
	const group = { kind: "group", parent: "Frequenzanalyse", name: "Bode-Diagramm", reason: "Zusammengehörig" } as const;
	await graphReviewRequest(request({ action: "start", level: "normal" }), async ({ sourceSubjects }) => {
		assert.equal(sourceSubjects?.[a.id], "reg");
		return [
			{ ...group, members: ["a", "b"] },
			{ ...group, members: ["b", "c"] },
			{ ...group, members: ["d", "unknown"] },
		];
	});
	const job = (await state()).job!;
	assert.deepEqual(job.suggestions, [{ ...group, members: ["a", "b", "c"] }]);
	assert.ok(!graphView().clusters.some(c => c.topic));
	assert.equal((await POST(request({ action: "apply", id: job.id, indices: [0] }))).status, 200);
	const view = graphView();
	const topic = view.clusters.find(c => c.topic)!;
	assert.equal(topic.parent, group.parent);
	assert.equal(topic.subjectId, hybrid.subject);
	assert.deepEqual(topic.members, ["a", "b", "c"]);
	assert.deepEqual(view.nodeSessions.b, [a.id]);
	assert.deepEqual(graphStore.readNodes(), raw);
	assert.ok(view.positions?.a);
	assert.equal(deleteGraphNode("b").ok, true);
	assert.deepEqual(graphView().clusters.find(c => c.topic)?.members, ["a", "c"]);
	graphStore.appendNode(node("b", a.id));
	assert.deepEqual(graphView().clusters.find(c => c.topic)?.members, ["a", "c"]);
	assert.equal((await POST(request({ action: "undo", id: job.id }))).status, 200);
	assert.ok(!graphView().clusters.some(c => c.topic));
});

it("suppresses displaced source headings and refuses a topic preview after a subject change", async () => {
	const hybrid = { subject: "reg", selection: "auto", checks: "off", diagnosis: "active" } as const;
	const chat = chatStore.createChat("Test", undefined, hybrid);
	const members = ["a", "b", "c"];
	graphStore.rewriteLedgers({ nodes: members.map(id => node(id, chat.id)) });
	const group = { kind: "group", name: "Bode-Diagramm", members, reason: "Zusammengehörig" } as const;
	await graphReviewRequest(request({ action: "start", level: "normal" }), async () => [
		{ kind: "title", name: "Frequenzanalyse", id: chat.id, reason: "Thema" }, group,
	]);
	const job = (await state()).job!;
	assert.deepEqual(job.suggestions, [group]);
	chatStore.saveHybrid(chat.id, { ...hybrid, subject: "math" });
	assert.equal((await POST(request({ action: "apply", id: job.id, indices: [0] }))).status, 409);
	assert.deepEqual(graphStore.readReviews(), []);
});

// A review can return before the layout settles.
// Observe the same readiness signal as the graph panel.
async function finishedReview() {
	for (let i = 0; i < 100; i++) {
		const { job } = await state();
		assert.ok(job);
		if (job.phase !== "running") return job;
		await new Promise(resolve => setTimeout(resolve, 10));
	}
	throw new Error("Review still running");
}

it("applies clear decisions immediately and undoes the mixed run together without touching the source", async () => {
	const chain = { id: "arg_source", premises: ["n_a"], conclusion: "n_c", provenance: [], createdAt: "now" };
	graphStore.rewriteLedgers({ chains: [chain] });
	const saved = Object.fromEntries(["n_a", "n_b", "n_c", "n_d"].map((id, i) => [id, { x: 10000 * i, y: 0 }]));
	await commitPositions(saved);
	const label = { kind: "rename", id: "n_d", name: "Dynamik", reason: "Mehrdeutig" } as const;
	await graphReviewRequest(request({ action: "start", level: "normal" }), async () => [
		{ kind: "remove", premises: ["n_a"], conclusion: "n_c", reason: "Keine Folgerung", clear: true },
		{ kind: "link", relation: "Verwandt mit", from: "n_c", to: "n_a", reason: "Gemeinsame Struktur", clear: true },
		label,
	]);
	const job = await finishedReview();
	assert.equal(job.applied?.length, 2);
	const settled = graphStore.readPositions();
	assert.notDeepEqual(settled, saved, "a stronger related concept must invalidate the previous dependency layout");
	assert.deepEqual(Object.keys(settled).sort(), Object.keys(saved));
	assert.deepEqual(job.suggestions, [label]);
	assert.deepEqual(graphView().edges, [{ from: "n_a", to: "n_c", relation: "Verwandt mit" }]);
	assert.deepEqual(graphView().logicalEdges, []);
	assert.equal(graphView().chains.length, 0);
	assert.deepEqual(graphStore.readChains(), [chain]);
	assert.equal((await POST(request({ action: "apply", id: job.id, indices: [0] }))).status, 200);
	assert.equal(graphStore.readReviews().length, 1);
	assert.equal((await state()).last?.count, 3);
	assert.deepEqual(graphStore.readPositions(), settled);
	assert.equal(graphView().propositions.find(n => n.id === "n_d")?.name, "Dynamik");
	assert.equal((await POST(request({ action: "undo", id: job.id }))).status, 200);
	assert.deepEqual(graphView().chains, [chain]);
	assert.deepEqual(graphView().edges, [{ from: "n_a", to: "n_c" }]);
	assert.equal(graphView().propositions.find(n => n.id === "n_d")?.name, "n_d");
});

it("undo is available immediately and stale automatic decisions never write", async () => {
	const clear = { ...suggestions[0]!, clear: true };
	const start = { action: "start", level: "quick" };
	await graphReviewRequest(request(start), async () => [clear]);
	const job = await finishedReview();
	assert.equal(job.applied?.length, 1);
	const lateCancel = await POST(request({ action: "cancel", id: job.id }));
	assert.deepEqual((await lateCancel.json()).job.applied, job.applied);
	assert.equal(graphView().propositions.length, 3);
	assert.equal((await POST(request({ action: "undo", id: job.id }))).status, 200);
	assert.equal(graphView().propositions.length, 4);
	await graphReviewRequest(request(start), async () => {
		graphStore.appendNode(node("n_fresh"));
		return [clear];
	});
	assert.equal((await state()).job?.phase, "failed");
	assert.deepEqual(graphStore.readReviews(), []);
});

it("continues a graph conversation, confirms an archived subject and reverts only the graph placement", async () => {
	const { readSubjectCatalog } = await import("../src/agent/subjects.ts");
	graphStore.upsertSource({ id: "src_a", filePath: "/private/analysis2.pdf", importedAt: "now" });
	const start = { action: "start", level: "normal", messages: ["Ordne Analysis zu."] };
	await graphReviewRequest(request(start), async ({ chat, onPlan }) => {
		assert.equal(chat?.sources[0]?.label, "analysis2.pdf");
		onPlan({ answer: "Welches Fach?" });
		return [];
	});
	const first = (await state()).job!;
	assert.equal(first.chat?.answer, "Welches Fach?");
	await graphReviewRequest(request({ ...start, id: first.id, messages: [...start.messages, "Welches Fach?", "Analysis II, früheres Fach"] }),
		async ({ chat, onPlan, sourceSubjects }) => {
			assert.equal(chat?.messages.length, 3);
			onPlan({ answer: "Vorschau", subjects: [{ title: "Analysis II", archived: true, sources: [1] }] });
			assert.ok(sourceSubjects?.src_a);
			return [{ kind: "group", name: "Integration", members: ["n_a", "n_b", "n_c"], reason: "Zusammengehörig", clear: true }];
		});
	const second = (await state()).job!;
	assert.equal(second.chat?.changes?.length, 2);
	assert.deepEqual(readSubjectCatalog().subjects, []);
	assert.equal(second.suggestions.length, 1);
	assert.equal((await POST(request({ action: "apply", id: second.id, indices: [0] }))).status, 200);
	const subject = readSubjectCatalog().subjects[0]!;
	assert.equal(subject.archived, true);
	assert.equal(graphView().sourceSubjects?.src_a, subject.id);
	assert.equal(graphView().clusters[0]?.subjectTitle, "Analysis II");
	assert.equal(graphView().clusters[0]?.label, "Integration");
	assert.equal(graphStore.readSources().find(s => s.id === "src_a")?.subject, undefined);
	assert.equal((await POST(request({ action: "undo", id: second.id }))).status, 200);
	assert.equal(graphView().sourceSubjects?.src_a, undefined);
	await graphReviewRequest(request(start), async ({ onPlan }) => {
		onPlan({ answer: "Umbenennen", subjects: [{ id: subject.id, title: "Analysis 2", archived: false }] });
		return [];
	});
	const third = (await state()).job!;
	assert.equal((await POST(request({ action: "apply", id: third.id, indices: [] }))).status, 200);
	assert.deepEqual(readSubjectCatalog().subjects, [{ ...subject, title: "Analysis 2", archived: false }]);
});

it("previews changes to statement granularity, preserves raw evidence and can remove a part independently", async () => {
	const raw = [{ ...node("n_a"), statement: "Satz A. Satz B." }, node("n_b"), node("n_c")];
	graphStore.rewriteLedgers({ nodes: raw, chains: [] });
	const parts = [{ name: "A", statement: "Satz A." }, { name: "B", statement: "Satz B." }];
	await graphReviewRequest(request({ action: "start", level: "normal" }), async () => [
		{ kind: "split", id: "n_a", parts, reason: "Eigenständige Aussagen", clear: true },
		{ kind: "hide", id: "n_c", reason: "Chatrest", clear: true },
	]);
	const job = await finishedReview();
	assert.equal(job.suggestions.length, 2);
	assert.equal(job.applied, undefined);
	assert.equal((await POST(request({ action: "apply", id: job.id, indices: [0, 1] }))).status, 200);
	const part = graphView().propositions.find(n => n.name === "A")!;
	assert.equal(deleteGraphNode(part.id).ok, true);
	assert.deepEqual(graphView().propositions.map(n => n.name), ["n_b", "B"]);
	assert.deepEqual(graphStore.readNodes(), raw);
	await POST(request({ action: "undo", id: (await state()).last!.id }));
	assert.equal((await POST(request({ action: "undo", id: job.id }))).status, 200);
	assert.deepEqual(graphView().propositions, raw);
});

it("keeps a recovered definition and its dependencies undoable and tied only to the quoted source", async () => {
	const op = {
		kind: "foundation" as const, id: "n_a", name: "Mittelwert", statement: "Das Mittel ist die Summe geteilt durch die Anzahl.",
		source: node("n_a").provenance[0]!, dependents: ["n_a", "n_b"], reason: "Beide benötigen das Mittel.", clear: true,
	};
	const raw = graphStore.readNodes();
	const start = { action: "start", level: "deep" };
	await graphReviewRequest(request(start), async () => [op]);
	const job = await finishedReview();
	const view = graphView();
	const recovered = view.propositions.find(n => n.statement === op.statement)!;
	assert.deepEqual(recovered.provenance, [op.source]);
	assert.deepEqual(view.edges.filter(e => e.from === recovered.id).map(e => [e.relation, e.to]),
		[["Voraussetzung für", "n_a"], ["Voraussetzung für", "n_b"]]);
	assert.deepEqual(view.chains, []);
	assert.deepEqual(graphStore.readNodes(), raw);
	assert.equal((await POST(request({ action: "undo", id: job.id }))).status, 200);
	assert.deepEqual(graphView().propositions, raw);

	await graphReviewRequest(request(start), async () => [op]);
	await finishedReview();
	graphStore.rewriteLedgers({ nodes: raw.map(n => node(n.id, "src_other")) });
	assert.deepEqual(graphStore.readReviews(), []);
	assert.ok(!graphView().propositions.some(n => n.statement === op.statement));
});

it("limits source moves to the known catalog and leaves the original import untouched", async () => {
	const { subjectCatalogPath } = await import("../src/agent/subjects.ts");
	fs.writeFileSync(subjectCatalogPath, JSON.stringify([{ id: "math", title: "Mathematik", semester: "", sources: [] }]));
	graphStore.upsertSource({ id: "src_a", filePath: "/private/analysis.pdf", importedAt: "now" });
	await graphReviewRequest(request({ action: "start", level: "deep" }), async () => [
		{ kind: "assign", id: "src_a", subject: "unknown", reason: "Falsch" },
		{ kind: "assign", id: "src_a", subject: "math", reason: "Analysis", clear: true },
	]);
	const job = await finishedReview();
	assert.equal(job.suggestions.length, 1);
	assert.equal(job.labels?.math, "Mathematik");
	assert.equal(job.applied, undefined);
	assert.equal((await POST(request({ action: "apply", id: job.id, indices: [0] }))).status, 200);
	assert.equal(graphView().sourceSubjects?.src_a, "math");
	assert.equal(graphStore.readSources().find(s => s.id === "src_a")?.subject, undefined);
});

it("does not automatically override an earlier deliberate placement", async () => {
	graphStore.writeReviews([{ id: "original", level: "normal", createdAt: "now",
		operations: [{ kind: "group", decidedBy: "confirmed", name: "Eigenwerte", members: ["n_a", "n_b", "n_c"] }] }]);
	await graphReviewRequest(request({ action: "start", level: "normal" }), async () => [
		{ kind: "group", name: "Matrizen", members: ["n_a", "n_b", "n_c"], reason: "Alternative", clear: true },
	]);
	const job = await finishedReview();
	assert.equal(job.suggestions.length, 1);
	assert.equal(job.suggestions[0]!.clear, undefined);
	assert.equal(graphView().clusters.find(c => c.topic)?.label, "Eigenwerte");
});

it("resumes a failed cleanup only on unchanged data and keeps provider details private", async () => {
	const start = { action: "start", level: "deep", thinkingLevel: "high" };
	for (const stale of [false, true]) {
		await graphReviewRequest(request(start), async options => {
			options.completed!.push({ key: "first", result: {} });
			options.onUsage?.({ inputTokens: 10, outputTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 0, reasoningTokens: 0 });
			options.onProgress(1, 2);
			throw new Error("429 rate limit private");
		});
		const job = (await state()).job!;
		assert.equal(job.canResume, true);
		assert.match(job.error!, /Nutzungslimit/);
		assert.doesNotMatch(job.error!, /private/);
		assert.deepEqual(graphStore.readReviews(), []);
		if (stale) graphStore.appendNode(node("n_new"));
		const response = await graphReviewRequest(request({ action: "resume", id: job.id }), async options => {
			assert.equal(options.thinkingLevel, "high");
			assert.equal(options.completed![0]?.key, "first");
			options.onUsage?.({ inputTokens: 3, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 });
			return suggestions;
		});
		assert.equal(response.status, stale ? 409 : 200);
		assert.equal((await state()).job?.tokens, stale ? 16 : 20);
		assert.equal((await state()).job?.phase, stale ? "failed" : "ready");
		await POST(request({ action: "dismiss", id: job.id }));
	}
});

it("records a clean review without an undo entry, skips model setup and detects changed content independent of creation time", async () => {
	const start = { action: "start", level: "normal" };
	const calls: unknown[] = [];
	async function review() {
		await graphReviewRequest(request(start), async ({ tasks }) => {
			calls.push([...tasks!]);
			return [];
		});
		const job = await finishedReview();
		assert.equal(job.phase, "ready");
		await POST(request({ action: "dismiss", id: job.id }));
	}
	await review();
	await review();
	assert.equal(calls.length, 1);
	assert.deepEqual(graphStore.readReviews(), []);
	graphStore.rewriteLedgers({ nodes: graphStore.readNodes().map(n => n.id === "n_c" ? { ...n, statement: "changed" } : n) });
	await review();
	assert.deepEqual(calls[1], [["n_c", "knowledge"]]);
	graphStore.rewriteLedgers({ chains: [{ id: "arg_delta", premises: ["n_a", "n_b"], conclusion: "n_c", provenance: [], createdAt: "now" }] });
	await review();
	assert.deepEqual(calls[2], ["n_a", "n_b", "n_c"].map(id => [id, "connections"]));
	await review();
	assert.equal(calls.length, 3);
});

it("recovers a private checkpoint after process loss and clears it on completion or discard", async () => {
	const file = path.join(root, "graph", "review-checkpoint.json");
	for (const action of ["resume", "dismiss"]) {
		await graphReviewRequest(request({ action: "start", level: "deep" }), async options => {
			options.onProgress(0, 3);
			options.completed![0] = { key: "first", result: { links: [] } };
			options.onUsage?.({ inputTokens: 10, outputTokens: 2, cacheReadTokens: 4, cacheWriteTokens: 0, reasoningTokens: 0 });
			options.onCheckpoint?.(1);
			throw new Error("ETIMEDOUT private");
		});
		assert.equal(fs.statSync(file).mode & 0o777, 0o600);
		assert.doesNotMatch(fs.readFileSync(file, "utf8"), /private/);
		Reflect.deleteProperty(globalThis, "__lhGraphReview");
		const job = (await state()).job!;
		assert.equal(job.canResume, true);
		assert.equal(job.done, 1);
		assert.equal(job.usage?.read, 4);
		const model = { provider: "chatgpt", id: "gpt-6.3-astra" };
		const response = await graphReviewRequest(request({ action, id: job.id, model, thinkingLevel: "low" }), async options => {
			assert.deepEqual(options.model, model);
			assert.equal(options.thinkingLevel, "low");
			assert.equal(options.completed![0]?.key, "first");
			return suggestions;
		});
		assert.equal(response.status, 200);
		assert.equal(fs.existsSync(file), false);
		if (action === "resume") await POST(request({ action: "dismiss", id: job.id }));
	}
});

it("restores an interrupted running review without automatically calling the model", async () => {
	const pending = Promise.withResolvers<ReviewSuggestion[]>();
	await graphReviewRequest(request({ action: "start", level: "normal" }), async options => {
		options.onProgress(0, 4);
		options.completed![0] = { key: "first", result: {} };
		options.onCheckpoint?.(1);
		return pending.promise;
	});
	assert.equal((await state()).job?.phase, "running");
	Reflect.deleteProperty(globalThis, "__lhGraphReview");
	const job = (await state()).job!;
	assert.equal(job.phase, "failed");
	assert.equal(job.canResume, true);
	assert.equal(job.done, 1);
	assert.match(job.error!, /unterbrochen/);
	pending.resolve([]);
	await POST(request({ action: "dismiss", id: job.id }));
});
