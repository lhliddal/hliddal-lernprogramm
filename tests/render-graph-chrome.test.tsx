/**
 * Empty-graph chrome pins (empty-graph chrome wave, owner 2026-09-25):
 * Import Notes renders ALWAYS — the one action that works on an empty
 * graph, the entry point itself; search renders only when the
 * snapshot has nodes (dead controls are lies — the honesty principle).
 * GraphChromeRow is the pure seam (the DeleteNodeBody pattern): SSR of
 * both states pins the ruling. A mounted GraphView additionally checks the
 * transition from an unknown graph to a failed or genuinely empty one.
 */

import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createElement } from "react";
import { parseHTML } from "linkedom";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import { GraphChromeRow, GraphEmptyState, GraphView, NodeCardDetails, NodeCardText } from "../components/graph-view.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import type { GraphSnapshot } from "../src/core/index.ts";

/** Ref doubles — the SSR harness never attaches them. */
const ref = { current: null };

it("the node card explains an inferred special case from both ends without implying a proof", () => {
	const nodes = ["Trigonometrische Substitution", "Substitutionsregel"].map((name, i) => ({
		id: String(i), name, statement: "", aliases: [], provenance: [], createdAt: "",
	}));
	const reason = "Hier wird eine trigonometrische Funktion als Variablenwechsel gewählt.";
	const snapshot: GraphSnapshot = {
		nodes, propositions: nodes, logicalEdges: [], impLinks: [], chains: [],
		edges: [{ from: "0", to: "1", relation: "Spezialfall von", inferred: true, reason }],
		sessions: {}, fileSources: {}, nodeSessions: {},
		clusters: [
			{ id: "trig", label: "Integration", topic: true, subjectTitle: "Analysis II", members: ["0"] },
			{ id: "sub", label: null, subjectTitle: "Analysis I", members: ["1"] },
		],
	};
	const visible = new Set(nodes.map(n => n.id));
	for (const node of nodes) {
		const html = renderToStaticMarkup(createElement(NodeCardDetails, { node, snapshot, visible, sourceIds: [], onSelect() {}, onClose() {} }));
		const label = "Verwandt mit";
		const targetSubject = node.id === "0" ? "Analysis I" : "Analysis II";
		const section = parseHTML(html).document.querySelector("section")!;
		assert.equal(section.querySelector("h3")?.textContent, label);
		const row = section.querySelector("button")!;
		assert.equal(row.firstElementChild?.textContent, targetSubject);
		assert.ok(row.textContent?.includes(nodes[node.id === "0" ? 1 : 0]!.name));
		assert.ok(row.textContent?.includes(reason));
		assert.ok(row.textContent?.includes("Aus Aussagen erschlossen"));
		assert.doesNotMatch(html, /Baut auf|Daraus folgt/);
	}
});

it("combines joint derivations and prerequisites in both directions and keeps contextual reasons", () => {
	const nodes = ["Basis", "Zusatz", "Folge"].map(name => ({
		id: name, name, statement: "", aliases: [], provenance: [], createdAt: "",
	}));
	const snapshot: GraphSnapshot = {
		nodes, propositions: nodes, logicalEdges: [], impLinks: [], clusters: [],
		sessions: {}, fileSources: {}, nodeSessions: {},
		chains: [{ id: "arg_1", premises: ["Basis", "Zusatz"], conclusion: "Folge", provenance: [], createdAt: "" }],
		edges: [
			{ from: "Basis", to: "Folge", relation: "Voraussetzung für", reason: "Die Definition wird benötigt." },
			{ from: "Folge", to: "Basis", relation: "Verwandt mit", reason: "Beide verwenden dieselbe Formel." },
		],
	};
	for (const node of [nodes[0]!, nodes[2]!]) {
		const html = renderToStaticMarkup(createElement(NodeCardDetails, {
			node, snapshot, visible: new Set(nodes.map(n => n.id)), sourceIds: [], onSelect() {}, onClose() {},
		}));
		const doc = parseHTML(html).document;
		assert.deepEqual([...doc.querySelectorAll("h3")].map(h => h.textContent), [node.id === "Basis" ? "Grundlage für" : "Baut auf"]);
		assert.equal(doc.querySelectorAll("section button").length, node.id === "Basis" ? 1 : 2);
		assert.match(html, /Zusammen mit Zusatz/);
		assert.match(html, /Die Definition wird benötigt/);
		assert.match(html, /Beide verwenden dieselbe Formel/);
	}
});

const PROPS = {
	query: "",
	onQuery: () => {},
	noMatch: false,
	importing: false,
	searchInputRef: ref,
	onImportFiles: () => {},
	onOpenChains: () => {},
};

describe("GraphChromeRow — the empty-graph ruling (owner, 2026-09-25)", () => {
	it("EMPTY graph: Import and source inventory render; canvas search/settings stay absent", () => {
		const html = renderToStaticMarkup(createElement(GraphChromeRow, { ...PROPS, isEmpty: true }));
		assert.ok(html.includes('data-testid="import-notes"'));
		assert.ok(html.includes("Neue Daten"));
		assert.ok(html.includes("lucide-waypoints"));
		assert.ok(!html.includes("lucide-upload"));
		assert.ok(!html.includes("Knoten und Themen…"), "search is a lie on an empty graph");
		// the settings gear is the lucide-settings svg (tooltip wave: its old
		// native title is gone — the styled tooltip carries the label now)
		assert.ok(!html.includes("lucide-settings"), "settings is a lie on an empty graph");
		assert.ok(!html.includes('data-testid="graph-review"'));
		assert.ok(html.includes('data-testid="open-chain-table"'), "source inventory includes chats/files without graph nodes");
		assert.equal(html.split("graph-chrome-fade-in").length - 1, 1, "only the inventory button has the appearance animation");
	});

	it("before the first graph answer, no empty-graph prompt shows (it would flash over a populated graph)", () => {
		const html = renderToStaticMarkup(createElement(ServerEventsProvider, { children: createElement(GraphView, {}) }));
		assert.ok(!html.includes("Starte eine Sitzung, um mit dem Lernen zu beginnen."));
		assert.ok(html.includes('aria-busy="true"'));
	});

	it("empty graph uses the same session-first lead and secondary material guidance as home", () => {
		const html = renderToStaticMarkup(createElement(GraphEmptyState));
		assert.ok(html.includes("<p>Starte eine Sitzung, um mit dem Lernen zu beginnen.</p>"));
		assert.ok(html.includes("Hänge Unterlagen über die Büroklammer an oder ziehe sie hierher.</p>"));
		assert.ok(!html.includes("import notes to build"));
	});

	it("only a successful empty snapshot shows the empty-graph prompt", async (t) => {
		const dom = parseHTML("<html><body><div id='root'></div></body></html>");
		const empty: GraphSnapshot = {
			nodes: [], propositions: [], edges: [], logicalEdges: [], impLinks: [], chains: [],
			sessions: {}, fileSources: {}, nodeSessions: {}, clusters: [],
		};
		const requests: Array<{ resolve: (response: Response) => void; reject: (error: Error) => void }> = [];
		const globals = {
			window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement,
			Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
			fetch: async (input: unknown) => {
				switch (String(input)) {
					case "/api/graph": return new Promise<Response>((resolve, reject) => requests.push({ resolve, reject }));
					case "/api/graph/render-settings": return Response.json({});
					case "/api/graph/status": return Response.json({ runs: [] });
					case "/api/graph/costs": return Response.json(null);
					case "/api/graph/sources": return new Response(null, { status: 503 });
					default: throw new Error(`Unexpected fixture fetch: ${input}`);
				}
			},
		};
		const saved = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		t.mock.method(console, "error", () => {});
		const { createRoot } = await import("react-dom/client");
		const host = document.getElementById("root")!;
		const root = createRoot(host);
		const prompt = "Starte eine Sitzung, um mit dem Lernen zu beginnen.";
		const failure = "Wissensgraph konnte nicht geladen werden.";
		const refresh = async () => {
			await act(async () => window.dispatchEvent(new dom.window.Event("lh:graph-revision")));
			return requests.at(-1)!;
		};
		try {
			await act(async () => root.render(
				<InteractionLayersProvider><ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
					<GraphView />
				</ServerEventsProvider></InteractionLayersProvider>,
			));
			assert.equal(requests.length, 1);
			assert.ok(host.querySelector('[aria-busy="true"]'));
			assert.ok(!host.textContent?.includes(prompt));
			await act(async () => requests[0]!.resolve(Response.json({ error: "Unavailable" }, { status: 503 })));
			assert.ok(host.textContent?.includes(failure));
			assert.ok(!host.textContent?.includes(prompt));
			assert.equal(host.querySelector('[aria-busy="true"]'), null);

			const rejected = await refresh();
			await act(async () => rejected.reject(new Error("Offline")));
			assert.ok(host.textContent?.includes(failure));
			assert.ok(!host.textContent?.includes(prompt));

			const recovered = await refresh();
			await act(async () => recovered.resolve(Response.json(empty)));
			assert.ok(host.textContent?.includes(prompt));
			assert.ok(!host.textContent?.includes(failure));
			assert.equal(host.querySelector('[aria-busy="true"]'), null);

			const refetch = await refresh();
			assert.ok(host.textContent?.includes(prompt), "keep the known empty snapshot while refreshing");
			await act(async () => refetch.resolve(Response.json({ error: "Unavailable" }, { status: 503 })));
			assert.ok(host.textContent?.includes(prompt), "a failed refresh does not discard the last snapshot");
			assert.ok(!host.textContent?.includes(failure));
		} finally {
			await act(async () => root.unmount());
			t.mock.restoreAll();
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
			}
		}
	});

	it("POPULATED graph: review sits with the chain table inside the same fading group", () => {
		const nodes = ["a", "b"].map(id => ({ id, name: id, statement: id, aliases: [], provenance: [], createdAt: "" }));
		const html = renderToStaticMarkup(createElement(GraphChromeRow, { ...PROPS, isEmpty: false, nodes }));
		assert.ok(html.includes('data-testid="import-notes"'));
		assert.ok(html.includes("Knoten und Themen…"));
		assert.ok(!html.includes("lucide-settings"));
		assert.ok(html.includes('data-testid="graph-chat"'));
		assert.ok(html.includes('data-testid="open-chain-table"'), "the chains entry renders");
		assert.ok(html.includes('data-testid="graph-review"'));
		// the appear-once fade rides exactly the gated controls, never Import Notes
		assert.equal(html.split("graph-chrome-fade-in").length - 1, 2, "search and actions fade in");
	});

	it("the no-match note renders only when the wrapper says so (its truth stays upstream)", () => {
		const html = renderToStaticMarkup(
			createElement(GraphChromeRow, { ...PROPS, isEmpty: false, query: "zzz", noMatch: true }),
		);
		assert.ok(html.includes("Keine passenden Knoten."));
		const quiet = renderToStaticMarkup(
			createElement(GraphChromeRow, { ...PROPS, isEmpty: false, query: "zzz", noMatch: false }),
		);
		assert.ok(!quiet.includes("Keine passenden Knoten."));
	});
});

/** The node detail card renders its name and statement like other tool
 *  content, so math no longer shows as raw dollars. NodeCardText is the
 *  seam: the card itself only mounts from GraphView's click state. */
describe("node detail card text", () => {
	const render = (name: string, statement: string) => renderToStaticMarkup(createElement(NodeCardText, { name, statement }));
	const formulas = (html: string) => html.split('class="katex"').length - 1;

	it("renders math in the name and in the statement", () => {
		const html = render(String.raw`Euler's formula $e^{ix}$`, String.raw`For real $x$, $e^{ix}=\cos x+i\sin x$.`);
		assert.equal(formulas(html), 3);
		assert.ok(!html.includes("$"), "no raw dollar delimiters remain");
		assert.ok(html.includes("For real"), "the surrounding prose survives");
	});

	it("renders a display block in the statement as display math", () => {
		const html = render("Gaussian integral", "Over the real line:\n\n$$\n" + String.raw`\int_{-\infty}^{\infty}e^{-x^2}\,dx=\sqrt{\pi}` + "\n$$");
		assert.equal(formulas(html), 1);
		assert.ok(html.includes("katex-display"));
	});

	it("typesets a bare Bode limit and decimal logarithm without altering code or links", () => {
		const statement = "The DC gain G(0) is the low-frequency limit: |G(jω)| → |G(0)| as ω → 0, i.e. 20·log10|G(0)| dB. `G(0)` and [G(0)](https://example.invalid/).";
		const { document } = parseHTML(render("DC gain", statement));
		const tex = [...document.querySelectorAll(".katex")].map(el => el.getAttribute("data-tex"));
		assert.equal(tex.length, 4);
		assert.equal(tex[1]?.replace(/\s+/g, " ").trim(), String.raw`|G(j\omega )| \to |G(0)|`);
		assert.match(tex[2] ?? "", /\\omega\s+\\to\s+0/);
		assert.match(tex[3] ?? "", /\\log_\{10\}.*\\mathrm\{dB\}/);
		assert.equal(document.querySelector('[data-streamdown="inline-code"]')?.textContent, "G(0)");
		assert.equal(document.querySelector('[data-streamdown="link"]')?.textContent, "G(0)");
	});

	it("leaves plain text as plain text", () => {
		const statement = "The maximum ratio of broad money a bank can create from each unit of base money.";
		const html = render("Money multiplier", statement);
		assert.equal(formulas(html), 0);
		assert.ok(html.includes("Money multiplier") && html.includes(statement));
	});

	it("uses the shared Markdown and image-safety policy without changing the source fields", () => {
		const source = {
			name: "**Meaning** $x$",
			statement: "A [reference](https://example.invalid/) and `literal` code.\n\n| Value | Meaning |\n| --- | --- |\n| $x$ | Variable |\n\n![untrusted](https://example.invalid/image.png)",
		};
		const before = structuredClone(source);
		const html = render(source.name, source.statement);
		const { document } = parseHTML(html);
		assert.equal(document.querySelector("strong")?.textContent, "Meaning");
		assert.equal(document.querySelector('[data-streamdown="inline-code"]')?.textContent, "literal");
		assert.ok(document.querySelector("table"), "ordinary Markdown tables use the shared renderer");
		assert.equal(document.querySelector("img"), null, "node content cannot load a remote image");
		assert.ok(html.includes("[Image blocked: untrusted]"));
		assert.deepEqual(source, before);
	});

	it("lets inline code inherit each card line's size and colour without changing its monospace surface", () => {
		const { document } = parseHTML(render("Name `x`", "Statement `x`"));
		const lines = [...document.querySelectorAll(".lh-prose")];
		assert.equal(lines.length, 2);
		for (const line of lines) {
			assert.ok(line.classList.contains("[&_[data-streamdown=inline-code]]:[font-size:inherit]"));
			assert.ok(line.classList.contains("[&_[data-streamdown=inline-code]]:[color:inherit]"));
			const code = line.querySelector('code[data-streamdown="inline-code"]');
			assert.ok(code);
			assert.equal(code.classList.length, 0, "the element adds no utilities that compete with the card's inheritance rules");
			assert.equal(code.getAttribute("style"), null);
		}
		const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
		assert.match(css, /@layer components\s*\{\s*code\[data-streamdown="inline-code"\]\s*\{\s*@apply rounded px-1\.5 py-0\.5 font-mono text-sm;\s*color:\s*var\(--lh-ink-code\);\s*\}/,
			"shared mono, padding, size and ink defaults sit below the card's utilities in the cascade");
	});

	it("gives the card a UI heading and readable statement typography", () => {
		const html = render("Name", "Statement");
		assert.equal(html.split("[--font-prose:var(--font-ui)]").length - 1, 1, "the heading uses the UI font");
		assert.match(html, /class="[^"]*font-semibold[^"]*\[--lh-prose-size:var\(--text-lg\)\][^"]*"/);
		assert.match(html, /class="[^"]*\[--lh-prose-size:var\(--text-sm\)\][^"]*"/);
	});
});
