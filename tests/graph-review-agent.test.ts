import { reviewContext } from "../src/agent/subagents/graph-review-context.ts";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type JsonObject, type TranscriptContext } from "@earendil-works/pi-ai";
import { reviewGraph, verifyReview } from "../src/agent/subagents/graph-review.ts";
import type { GraphNode } from "../src/core/contracts.ts";

function node(i: number): GraphNode {
	return {
		id: `n_${i}`, name: `Formel ${i}`, statement: `Thema ${i % 3}, Aussage ${i}`,
		createdAt: "", aliases: [], provenance: [{ chatId: i < 45 ? "a" : "b", messageId: String(i) }],
	};
}

function engine(steps: FauxResponseStep[]) {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function submit(
	merges: { from: string; into: string; reason: string }[] = [],
	derivations: { premises: string[]; conclusion: string; reason: string }[] = [],
	extra: JsonObject = {},
) {
	return fauxAssistantMessage([fauxToolCall("submit_review", { merges, derivations, ...extra })], { stopReason: "toolUse" });
}

function prompt(context: TranscriptContext) {
	const user = context.messages.find(m => m.role === "user");
	assert.ok(user);
	return JSON.parse(typeof user.content === "string" ? user.content : user.content.map(part => part.type === "text" ? part.text : "").join(""));
}

it("reviews quick hotspots once, covers the graph in thematic batches and uses excerpts only in deep mode", async () => {
	const nodes = Array.from({ length: 60 }, (_, i) => node(i));
	nodes[59]!.name = nodes[58]!.name;
	for (const level of ["quick", "normal", "deep"] as const) {
		const seen = new Set<string>();
		let clusters = 0;
		const progress: number[] = [];
		let total = 0;
		let calls = 0;
		const step: FauxResponseStep = context => {
			const tools = context.messages.flatMap(m => m.role === "system" ? m.toolsAdded ?? [] : []);
			const batch = prompt(context);
			const expandable = level !== "quick" && batch.nodes.length < nodes.length;
			assert.deepEqual(tools.map(tool => tool.name), expandable ? ["find_candidates", "submit_review"] : ["submit_review"]);
			for (const cluster of batch.clusters) {
				clusters++;
				assert.equal(cluster.label, "Notiz.pdf");
				assert.equal(cluster.subjectTitle, "Mechanik");
				assert.ok(cluster.terms.includes("Formel 0"));
				assert.ok(cluster.terms.some((term: string) => Number(term.split(" ")[1]) >= 50));
			}
			for (const n of batch.nodes) seen.add(n.id);
			if (level === "deep") {
				assert.equal(batch.excerpts.length, 1);
				assert.equal(batch.excerpts[0].ids.length, batch.nodes.length);
				if (!calls) assert.ok(batch.nodes.some((n: GraphNode) => Number(n.id.slice(2)) >= 45));
			} else assert.deepEqual(batch.excerpts, []);
			calls++;
			return submit([], [], { titles: batch.clusters.map(() => ({ id: "src_a", name: "Drehmoment", reason: "Thema" })) });
		};
		const suggestions = await reviewGraph({
			graph: { nodes, chains: [] }, level, signal: new AbortController().signal,
			clusters: [{ id: "src_a", label: "/private/Notiz.pdf", subjectTitle: "Mechanik", members: nodes.map(n => n.id) }],
			engine: engine(Array(10).fill(step)),
			excerpt: () => { assert.equal(level, "deep"); return "One shared passage"; },
			onProgress: (done, count) => { progress.push(done); total = count; },
		});
		assert.equal(clusters, 1);
		assert.deepEqual(suggestions, [{ kind: "title", id: "src_a", name: "Drehmoment", reason: "Thema" }]);
		assert.equal(calls, total);
		assert.deepEqual(progress, Array.from({ length: total + 1 }, (_, i) => i));
		if (level === "quick") {
			assert.equal(calls, 1);
			assert.ok(seen.size < nodes.length && seen.has("n_58") && seen.has("n_59"));
		} else assert.equal(seen.size, nodes.length);
	}
});

it("allows only references from the batch and accounts for the retry", async () => {
	const from = "n_1", into = "n_2", reason = "Identisch";
	const valid = { from, into, reason };
	const chain = { premises: [into], conclusion: "n_3", reason: "Direkte Folge" };
	let requests = 0;
	const suggestions = await reviewGraph({
		graph: { nodes: [node(1), node(2), node(3)], chains: [] }, clusters: [],
		level: "normal", signal: new AbortController().signal,
		engine: engine([() => submit([{ ...valid, from: "unseen" }]), () => submit([valid], [chain])]),
		excerpt: () => undefined, onProgress: () => {}, onUsage: () => { requests++; },
	});
	assert.equal(requests, 2);
	assert.deepEqual(suggestions, [{ kind: "merge", ...valid }, { kind: "derive", ...chain }]);
});

it("looks up an implicit prerequisite across languages and verifies both sources after replay", async () => {
	const nodes = [
		{ ...node(1), name: "Geschwindigkeit", statement: "Die Geschwindigkeit ist die zeitliche Ableitung des Orts." },
		{ ...node(2), name: "Stromstärke", statement: "Die Stromstärke ist die zeitliche Ableitung der Ladung." },
		{ ...node(46), name: "Derivative", statement: "A derivative is the limit of difference quotients." },
	];
	const links = [{ from: "n_1", to: "n_46", relation: "Anwendung von", reason: "Ableitung des Orts" }];
	const originals: string[] = [];
	const options = {
		graph: { nodes, chains: [], relations: [{ from: "n_1", to: "n_2", relation: "Analogie zu" as const }] },
		clusters: [], level: "normal" as const, tasks: new Map([["n_1", "connections" as const]]),
		sourceSubjects: { a: "Physik", b: "Analysis" }, completed: [],
		signal: new AbortController().signal, onProgress() {},
		excerpt(id: string) { originals.push(id); return "Original " + id; },
		engine: engine([context => {
			assert.deepEqual(prompt(context).nodes.map((n: GraphNode) => n.id), ["n_1", "n_2"]);
			return fauxAssistantMessage([
				fauxToolCall("find_candidates", { propositions: [{ id: "n_1", basis: ["Ableitung", "derivative"] }] }),
				fauxToolCall("submit_review", { links }),
			], { stopReason: "toolUse" });
		}, context => {
			const results = context.messages.filter(m => m.role === "toolResult");
			assert.ok(results.some(m => m.toolName === "submit_review" && m.isError));
			assert.ok(results.some(m => m.toolName === "find_candidates" && JSON.stringify(m.content).includes(nodes[2]!.statement)));
			// A retrieved candidate is never in focus or available as a proof premise.
			return submit([], [{ premises: ["n_46"], conclusion: "n_1", reason: "Unbelegt" }]);
		}, () => submit([], [], { links: [{ ...links[0], from: "n_2" }] }),
		() => submit([], [], { links: [{ ...links[0], clear: true }] }),
		context => {
			const { cases, statements } = prompt(context);
			assert.equal(cases.length, 1);
			assert.deepEqual(statements.map((s: { excerpt: string }) => s.excerpt), ["Original n_1", "Original n_46"]);
			return fauxAssistantMessage([fauxToolCall("verify_review", { results: [
				{ number: 1, decision: "apply", reason: "Aus beiden Aussagen belegt" },
			] })], { stopReason: "toolUse" });
		}]),
	};
	const proposals = await reviewGraph(options);
	assert.deepEqual(proposals, [{ ...links[0], kind: "link" }]);
	assert.deepEqual(await reviewGraph(options), proposals);
	assert.deepEqual(originals, []);
	const result = await verifyReview(options, [...proposals, ...proposals], new Set());
	assert.deepEqual(originals, ["n_1", "n_46"]);
	assert.deepEqual(result, [{ ...links[0], kind: "link", clear: true, reason: "Aus beiden Aussagen belegt" }]);
});

it("offers one precise name for a lone node and rejects a title for an unseen cluster", async () => {
	const rename = { id: "n_1", name: "Kinetische Energie", reason: "Präziser als die Nummer" };
	const suggestions = await reviewGraph({
		graph: { nodes: [node(1)], chains: [] }, clusters: [],
		level: "quick", signal: new AbortController().signal,
		engine: engine([() => submit([], [], { titles: [rename] }), () => submit([], [], { renames: [rename] })]),
		excerpt: () => undefined, onProgress: () => {},
	});
	assert.deepEqual(suggestions, [{ kind: "rename", ...rename }]);
});

it("recovers a missing shared prerequisite only from its exact anchored source after checking the graph", async () => {
	const definition = "Der Mittelwert ist die Summe der Messwerte geteilt durch ihre Anzahl.";
	const nodes = [
		{ ...node(1), name: "Varianz", statement: "Die Varianz mittelt quadrierte Abweichungen vom Mittelwert." },
		{ ...node(46), name: "Sample centering", statement: "Center a sample by subtracting its arithmetic mean." },
	];
	const foundation = {
		id: "n_1", name: "Mittelwert", statement: definition, dependents: ["n_1", "n_46"],
		reason: "Beide Verfahren bilden zuerst den Mittelwert.",
	};
	const approve = () => fauxAssistantMessage([fauxToolCall("verify_review", { results: [
		{ number: 1, decision: "apply", reason: foundation.reason },
	] })], { stopReason: "toolUse" });
	const options = {
		graph: { nodes, chains: [] }, clusters: [], level: "normal" as const, tasks: new Map([["n_1", "knowledge" as const]]),
		signal: new AbortController().signal, onProgress() {},
		excerpt: (id: string) => id === "n_1" ? "TEACHER [1] " + definition : nodes[1]!.statement,
		engine: engine([
			() => submit([], [], { foundations: [foundation] }),
			() => fauxAssistantMessage([fauxToolCall("find_candidates", { propositions: [
				{ id: "n_1", basis: ["Mittelwert", "arithmetic mean"] },
			] })], { stopReason: "toolUse" }),
			() => submit([], [], { foundations: [{ ...foundation, statement: "Eine erfundene Definition." }] }),
			() => submit([], [], { foundations: [foundation] }),
			approve, approve,
		]),
	};
	const proposals = await reviewGraph(options);
	assert.deepEqual(proposals, [{ ...foundation, kind: "foundation", source: nodes[0]!.provenance[0] }]);
	assert.deepEqual(await verifyReview(options, proposals, new Set()), [{ ...proposals[0], clear: true }]);
	assert.deepEqual(await verifyReview({ ...options, excerpt: () => undefined }, proposals, new Set()), []);
});

it("reuses subject-specific topic paths across batches and accepts one addition from another chat", async () => {
	const nodes = Array.from({ length: 60 }, (_, i) => node(i));
	nodes[1]!.provenance[0]!.chatId = "c";
	const old = { subject: "M", parent: "Dynamik", name: "Drehmoment" };
	const addition = { name: old.name, parent: old.parent, members: ["n_1"], reason: "Hebelarm" };
	const next = { name: "Drehimpuls", parent: "Dynamik", members: ["n_2", "n_3", "n_4"], reason: "Drallsatz" };
	let calls = 0;
	const step: FauxResponseStep = context => {
		const batch = prompt(context);
		assert.deepEqual(batch.clusters, []);
		if (!calls++) {
			assert.deepEqual(batch.topics, [{ ...old, members: ["n_0"] }]);
			assert.ok(batch.nodes.some((n: GraphNode) => n.id === "n_45"));
			return submit([], [], { groups: [{ ...addition, members: ["n_1", "n_45"] }] });
		}
		if (calls === 2) return submit([], [], { groups: [addition, next] });
		assert.ok(batch.topics.some((t: typeof old) => t.name === next.name && t.subject === "M" && t.parent === next.parent));
		return submit();
	};
	const suggestions = await reviewGraph({
		graph: { nodes, chains: [{
			id: "arg", premises: ["n_1", "n_2", "n_3", "n_4", "n_45"], conclusion: "n_0", createdAt: "", provenance: [],
		}] }, sourceSubjects: { a: "M", b: "T", c: "M" },
		clusters: [
			{ id: "topic", topic: true, subjectId: "M", parent: old.parent, label: old.name, members: ["n_0"] },
			{ id: "c", label: "Notiz", members: ["n_1", "arg"] },
		],
		level: "normal", signal: new AbortController().signal,
		engine: engine(Array(4).fill(step)), excerpt: () => undefined, onProgress: () => {},
	});
	assert.equal(calls, 3);
	assert.deepEqual(suggestions, [{ kind: "group", ...addition }, { kind: "group", ...next }]);
});

it("reviews a large topic once, resolves only visible connection numbers and keeps clear decisions", async () => {
	const nodes = Array.from({ length: 60 }, (_, i) => node(i));
	const members = nodes.map(n => n.id);
	const reason = "Präziser";
	const step: FauxResponseStep = context => {
		const batch = prompt(context);
		if (!batch.clusters.length) return submit();
		assert.equal(batch.clusters[0].topic, true);
		assert.equal(batch.links[0].number, 1);
		assert.equal(batch.chains[0].number, 2);
		return submit([], [], {
			remove: [{ number: 1, reason, clear: true }],
			links: [{ from: "n_0", to: "n_1", relation: "Spezialfall von", reason }],
			groups: [{ name: "Dynamik", members: ["topic_a"], reason, clear: true }],
		});
	};
	const proposals = await reviewGraph({
		graph: { nodes, chains: [{ id: "arg", premises: ["n_0"], conclusion: "n_1", createdAt: "", provenance: [] }], relations: [{ from: "n_0", to: "n_1", relation: "Analogie zu" }] },
		clusters: [{ id: "topic_a", topic: true, label: "Alt", members }],
		level: "normal", signal: new AbortController().signal,
		engine: engine([() => submit([], [], { remove: [{ number: 3, reason }] }), step, step]),
		excerpt: () => undefined, onProgress: () => {},
	});
	assert.deepEqual(proposals, [
		{ kind: "unlink", from: "n_0", to: "n_1", relation: "Analogie zu", reason, clear: true },
		{ kind: "link", from: "n_0", to: "n_1", relation: "Spezialfall von", reason },
		{ kind: "group", name: "Dynamik", members, reason, clear: true },
	]);
});

it("uses compact source references, rejects unknown references and scopes a follow-up to the requested file", async () => {
	const { planGraphChat, reviewScope } = await import("../src/agent/subagents/graph-chat.ts");
	const chat = { messages: ["Ordne Analysis II"], subjects: [], sources: [
		{ id: "a", label: "analysis2.pdf" }, { id: "b", label: "analysis3.pdf" },
	] };
	const plan = (ref: number) => fauxAssistantMessage([fauxToolCall("submit_plan", {
		answer: "Vorschau", subjects: [{ title: "Analysis II", archived: true, sources: [ref] }],
		review: { task: "Themen aufteilen", sources: [ref] },
	})], { stopReason: "toolUse" });
	const input = {
		graph: { nodes: [node(1), node(46)], chains: [] }, clusters: [],
		level: "normal" as const, signal: new AbortController().signal,
		engine: engine([context => {
			assert.equal(JSON.stringify(prompt(context)).includes("Aussage"), false);
			return plan(3);
		}, () => plan(1)]), excerpt: () => undefined, onProgress: () => {},
	};
	const result = await planGraphChat(chat, input);
	assert.deepEqual(result.subjects?.[0]?.sources, [1]);
	assert.deepEqual(reviewScope(input, chat, result.review!).graph.nodes, [node(1)]);
});

it("keeps a dispersed topic intact, exposes disconnected ideas and assesses paths and subject choices in a separate overview", async () => {
	const nodes = Array.from({ length: 60 }, (_, i) => node(i));
	const clusters = [0, 1].map(i => ({
		id: "topic_" + i, label: i ? "Energie" : "Drehmoment", subjectId: "M", topic: true as const,
		members: nodes.filter((_, j) => j % 2 === i).map(n => n.id),
	}));
	const review: FauxResponseStep = ctx => {
		const data = prompt(ctx);
		const focus = data.nodes.filter((n: { comparison?: boolean }) => !n.comparison);
		assert.ok(clusters.some(c => c.members.every(id => focus.some((n: GraphNode) => n.id === id))));
		assert.ok(focus.every((n: { isolated?: boolean }) => n.isolated));
		return submit();
	};
	const proposals = await reviewGraph({
		graph: { nodes, chains: [] }, sourceSubjects: { a: "M", b: "M" }, clusters,
		catalog: { subjects: [{ id: "A", title: "Analysis" }], sources: [{ id: "a", label: "Die Quelle" }] },
		level: "deep", signal: new AbortController().signal, excerpt: () => undefined, onProgress: () => {},
		engine: engine([review, review, ctx => {
			const data = prompt(ctx);
			assert.equal(data.overview.length, 3);
			assert.equal(data.nodes, undefined);
			return fauxAssistantMessage([fauxToolCall("submit_review", {
				groups: [{ name: "Mechanik", members: ["1", "2"], reason: "Fachstruktur", clear: true }],
				assign: [{ source: 1, subject: "A", reason: "Einordnung prüfen" }],
			})], { stopReason: "toolUse" });
		}]),
	});
	const moved = proposals.filter(p => p.kind === "group");
	assert.deepEqual(moved.map(p => p.name).sort(), ["Drehmoment", "Energie"]);
	assert.ok(moved.every(p => p.parent === "Mechanik" && p.members.length === 30 && !p.clear));
	assert.ok(proposals.some(p => p.kind === "assign" && p.id === "a" && p.subject === "A" && !p.clear));
});

it("reuses completed sections and their suggestions when a later section fails", async () => {
	const completed: import("../src/agent/subagents/graph-review.ts").ReviewCheckpoint = [];
	const nodes = Array.from({ length: 100 }, (_, i) => node(i));
	const options = {
		completed, graph: { nodes, chains: [] }, level: "normal" as const, clusters: [],
		signal: new AbortController().signal, excerpt: () => undefined, onProgress: () => {},
	};
	let first = "";
	const step: FauxResponseStep = ctx => {
		const id = prompt(ctx).nodes[0].id;
		if (first) return submit();
		first = id;
		return submit([], [], { renames: [{ id, name: "Grundlage", reason: "Präziser" }] });
	};
	const model = engine([step, ...Array(12).fill(step)]);
	await assert.rejects(reviewGraph({ ...options, engine: model, onProgress(done) {
		if (done === 1) throw new Error("interrupted");
	} }), /interrupted/);
	assert.equal(completed.length, 1);
	let total = 0;
	const result = await reviewGraph({ ...options, engine: model, onProgress(_, count) { total = count; } });
	assert.ok(total > 1);
	assert.equal(completed.length, total);
	assert.equal(result[0]?.kind, "rename");
});

it("checks only open proposals and reserves questions for personal choices", async () => {
	const nodes = [node(0), node(1), node(2), node(3)];
	const decisions = await verifyReview({
		graph: { nodes, chains: [] }, level: "normal", signal: new AbortController().signal,
		clusters: [], excerpt: id => "Original " + id, onProgress() {},
		engine: engine([context => {
			const batch = prompt(context);
			assert.equal(batch.cases.length, 3);
			assert.equal(batch.statements[0].excerpt, "Original n_1");
			return fauxAssistantMessage([fauxToolCall("verify_review", { results: [
				{ number: 1, decision: "apply", reason: "Aus Original belegt" },
				{ number: 2, decision: "keep", reason: "Zu wenig Evidenz" },
				{ number: 3, decision: "personal", reason: "Zwei eigene Konventionen" },
			] })], { stopReason: "toolUse" });
		}]),
	}, nodes.map((n, i) => ({ kind: "rename", id: n.id, name: "Neu " + i, reason: "Name", clear: !i })), new Set());
	assert.deepEqual(decisions.map(op => ["id" in op && op.id, op.clear]), [["n_0", true], ["n_1", true], ["n_3", false]]);
});

it("keeps all incoming links and complete premises for a changed node across batches", async () => {
	const nodes = Array.from({ length: 62 }, (_, i) => node(i));
	const relations = nodes.slice(1).map(n => ({ from: n.id, to: "n_0", relation: "Anwendung von" as const }));
	nodes[0]!.statement = "Die Geschwindigkeit ist die zeitliche Ableitung des Orts.";
	nodes.push({ ...node(90), name: "Ableitung", statement: "Grenzwert des Differenzenquotienten." });
	const chains = [{ id: "arg_a", premises: ["n_1", "n_61"], conclusion: "n_0", provenance: [], createdAt: "" }];
	const { batches } = reviewContext({ nodes, chains, relations }, [], new Map(), "normal", 14000, new Map([["n_0", "knowledge"]]));
	assert.ok(batches[0]!.nodes.some(n => n.id === "n_90"), "the linked, uniquely named focus still gets a fresh comparison");
	assert.deepEqual([...batches[0]!.focus], ["n_0"]);
	const links = batches.flatMap(b => b.links);
	assert.equal(links.length, relations.length);
	assert.equal(new Set(links.map(l => l.from)).size, links.length);
	assert.deepEqual(batches.flatMap(b => b.chains.map(c => c.premises)), [chains[0]!.premises]);
	for (const b of batches) for (const chain of b.chains)
		for (const id of [...chain.premises, chain.conclusion]) assert.ok(b.nodes.some(n => n.id === id));
});

it("plans distinct work for changed sources, paths and dependencies without assigning unchanged neighbours", () => {
	const nodes = Array.from({ length: 6 }, (_, i) => node(i));
	const chains = [{ id: "arg", premises: ["n_2", "n_3"], conclusion: "n_4", provenance: [], createdAt: "" }];
	const { batches } = reviewContext({ nodes, chains }, [], new Map(), "normal", 14000, new Map([
		["n_0", "sources"], ["n_1", "structure"], ["n_2", "connections"],
	]));
	assert.deepEqual(batches.map(b => b.role).sort(), ["connections", "sources", "structure"]);
	assert.deepEqual(batches.flatMap(b => [...b.focus]).sort(), ["n_0", "n_1", "n_2"]);
	assert.deepEqual(batches.find(b => b.role === "connections")?.chains[0]?.premises, chains[0]!.premises);
});

it("retries missing submissions locally and restores compact subject references before validation", async () => {
	const subject = "670da843-05ea-40da-89bb-f3b28de1b625";
	const nodes = Array.from({ length: 10 }, (_, i) => node(i));
	const retries: string[] = [];
	const suggestions = await reviewGraph({
		graph: { nodes, chains: [] }, clusters: [], sourceSubjects: { a: subject }, level: "normal",
		signal: new AbortController().signal, excerpt: () => undefined, onProgress() {},
		onRetry: message => retries.push(message),
		engine: engine([() => fauxAssistantMessage([{ type: "text", text: "private" }]), ctx => {
			const batch = prompt(ctx);
			assert.equal(batch.nodes[0].subject, "F1");
			assert.equal(batch.nodes[0].subjects, undefined);
			return submit([], [], { groups: [{ name: "Analysis", members: nodes.map(n => n.id), subjectId: "F1", reason: "Inhalt" }] });
		}]),
	});
	assert.equal(retries.length, 1);
	assert.match(retries[0]!, /Abschnitt 1.*keine strukturierte/);
	assert.doesNotMatch(retries[0]!, /private/);
	assert.equal(suggestions.find(s => s.kind === "group")?.subjectId, subject);
});

it("stops a pending retry immediately on cancellation and never retries authentication errors", async () => {
	for (const transient of [true, false]) {
		const controller = new AbortController();
		let retries = 0;
		const errorMessage = transient ? "503 private" : "401 private";
		await assert.rejects(reviewGraph({
			graph: { nodes: [node(1)], chains: [] }, clusters: [], level: "normal",
			signal: controller.signal, excerpt: () => undefined, onProgress() {},
			onRetry() { retries++; controller.abort(); },
			engine: engine([fauxAssistantMessage("", { stopReason: "error", errorMessage })]),
		}), transient ? { name: "AbortError" } : /Anmeldung/);
		assert.equal(retries, transient ? 1 : 0);
	}
});

it("distinguishes persistent Claude limits from retryable stream failures without exposing provider text", async () => {
	const { reviewProblem } = await import("../src/agent/subagents/review-section.ts");
	for (const [raw, expected] of [
		["You've hit your limit · resets 3am", /Kontingent/],
		["not signed in", /Anmeldung/],
		["413 request too large", /Grösse/],
		["The model refused to complete the request", /abgelehnt/],
	] as const) {
		const problem = reviewProblem(new Error(raw + " private"));
		assert.match(problem.text, expected);
		assert.doesNotMatch(problem.text, /private/);
		assert.equal(problem.delay, undefined);
	}
	assert.ok(reviewProblem(new Error("claude CLI finished without streaming its response")).delay);
});
