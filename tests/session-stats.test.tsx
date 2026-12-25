import React, { act, useRef } from "react";
import assert from "node:assert/strict";
import { test, afterEach } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { StatsBar as StatsBarBase } from "../components/stats-bar.tsx";
import { InteractionLayersProvider, useInteractionLayer } from "../components/interaction-layers.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import type { ModelCatalogResponse, TurnUsage } from "../src/core/index.ts";
import { SurfaceRegion, usePageSurfaceBoundary } from "../components/plugin-surfaces.tsx";
import { INTERACTION_LAYER_Z_BASE } from "../components/host-dialog.tsx";
import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { modelFromAntigravityOffer } from "../src/agent/antigravity/catalog.ts";
import { toModelDto } from "../src/server/model-catalog.ts";

function StatsBar(props: React.ComponentProps<typeof StatsBarBase>) { return <InteractionLayersProvider><StatsBarBase {...props} /></InteractionLayersProvider>; }

(globalThis as Record<string, unknown>).React = React;
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, { window: dom.window, document: dom.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true });

test("meter keeps its measured numerator across selected-model/catalog changes, and renders post-compaction unknown", async () => {
	const originalFetch = globalThis.fetch;
	let selected = "a";
	const catalog: ModelCatalogResponse = {
		models: ["a", "b"].map((id, i) => ({ id, provider: "fixture", name: id, input: ["text"], reasoning: false, supportedLevels: ["off"], maxTokens: 1000, contextWindow: 100_000 * (i + 1), cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } })),
		providers: [], defaults: null, slots: { strong: null, cheap: null, vision: null }, rolePins: {} as ModelCatalogResponse["rolePins"],
	};
	globalThis.fetch = async (input) => {
		if (input === "/api/models") return Response.json(catalog);
		if (input === "/api/settings") return Response.json({ settings: { models: {} } });
		if (input === "/api/chats/fixture") return Response.json({ settings: { model: { provider: "fixture", id: selected }, thinkingLevel: "off" } });
		throw new Error(`unexpected fixture request ${String(input)}`);
	};
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const turn: TurnUsage = { id: "summary", messageId: "marker", at: "fixture", model: "fixture:a", steps: [{ inputTokens: 4300, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }] };
	const pricing = { cost: 0.003, unpriced: 0, turnCosts: { summary: 0.003 } };
	try {
		await act(async () => root.render(<StatsBar chatId="fixture" turns={[turn]} contextTokens={83_000} pricing={pricing} />));
		const context = () => host.querySelector('[data-testid="stats-context"]')?.textContent;
		assert.equal(context(), "83k / 100k", "summarizer's 4.3k money log is not the meter source");
		selected = "b";
		await act(async () => notifySettingsSaved("models"));
		assert.equal(context(), "83k / 200k", "only denominator changes");
		await act(async () => root.render(<StatsBar chatId="fixture" turns={[turn]} contextTokens={null} pricing={pricing} />));
		assert.equal(context(), "? / 200k");
		assert.equal(host.querySelector('[data-testid="stats-cost"]')?.textContent, "$0.0030", "summary spending is still visible");
		await act(async () => root.render(<StatsBar chatId="fixture" turns={[turn]} contextTokens={72_000} pricing={pricing} />));
		assert.equal(context(), "72k / 200k");
	} finally {
		await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch;
	}
});

function NewerView() {
	const ref = useRef<HTMLDivElement>(null);
	const layer = useInteractionLayer({ kind: "view", enabled: true, rootRef: ref });
	return <div ref={ref} data-testid="newer-view" style={{ zIndex: INTERACTION_LAYER_Z_BASE + layer.order }}>Newer session view</div>;
}

function SessionStatsFixture({ turns, view }: { turns: TurnUsage[]; view: boolean }) {
	const bodyRef = useRef<HTMLDivElement>(null);
	const target = usePageSurfaceBoundary({ active: true, viewKey: "fixture", bodyRef });
	return <div ref={bodyRef} data-testid="session-body">
		<div data-testid="native-body"><StatsBarBase chatId="fixture" turns={turns} contextTokens={42_000} portalHostRef={bodyRef} /></div>
		<SurfaceRegion target={target}>{view && <NewerView />}</SurfaceRegion>
	</div>;
}

test("cache hit rate appears only inside expanded session stats, follows the session log, and needs no pricing", async () => {
	const originalFetch = globalThis.fetch;
	const catalog: ModelCatalogResponse = { models: [], providers: [], defaults: null,
		slots: { strong: null, cheap: null, vision: null }, rolePins: {} as ModelCatalogResponse["rolePins"] };
	globalThis.fetch = async (input) => {
		if (input === "/api/models") return Response.json(catalog);
		if (input === "/api/settings") return Response.json({ settings: { models: {} } });
		if (input === "/api/chats/fixture") return Response.json({ settings: {} });
		throw new Error(`unexpected fixture request ${String(input)}`);
	};
	const host = document.createElement("div"); document.body.append(host);
	const root = createRoot(host);
	const turn = (read: number | undefined, write: number | undefined = 0): TurnUsage => ({
		id: "turn", messageId: "message", at: "2026-10-30T00:00:00Z", model: "unknown:unpriced",
		steps: [{ inputTokens: 100, outputTokens: 100_000, cacheReadTokens: read,
			cacheWriteTokens: write, reasoningTokens: 90_000 }],
	});
	const render = (turns: TurnUsage[], view = false) => root.render(<InteractionLayersProvider><SessionStatsFixture turns={turns} view={view} /></InteractionLayersProvider>);
	const statsDetail = () => document.querySelector('[data-testid="stats-detail"]');
	const cacheRow = () => statsDetail()?.querySelector('[data-testid="stats-cache-hit-rate"]') ?? null;
	const summary = () => host.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!;
	const figures = () => summary().querySelector(".lh-composer-stats-full")?.textContent;
	try {
		await act(async () => render([turn(900)]));
		const collapsedSummary = figures();
		assert.equal(collapsedSummary, "42k·—");
		assert.equal(cacheRow(), null);
		assert(!host.textContent?.includes("Cache-Trefferquote"), "no new chip in the collapsed bar");

		await act(async () => summary().click());
		const detail = statsDetail()!;
		assert.equal(cacheRow()?.textContent, "Cache-Trefferquote90.0%");
		assert(detail.contains(cacheRow()));
		assert.equal(detail.parentElement, host.querySelector('[data-testid="session-body"]'), "portal stays in the session's local paint stratum");
		await act(async () => cacheRow()!.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
		assert.equal(statsDetail(), detail, "pointerdown inside the portaled panel stays open");
		const labels = [...detail.querySelectorAll(".flex.justify-between > span:first-child")].map((el) => el.textContent);
		assert.deepEqual(labels.slice(0, 3), ["Kontext (letzte Anfrage)", "Gesamtkosten", "Cache-Trefferquote"]);
		assert.equal(figures(), collapsedSummary);

		// A view may open asynchronously with no outside pointerdown. It must
		// cover the stats portal as well as its originating native controls.
		await act(async () => render([turn(900)], true));
		assert.equal(statsDetail(), detail);
		assert(detail.hasAttribute("inert"));
		assert.equal(detail.getAttribute("aria-hidden"), "true");
		assert(summary().closest('[inert]'));
		const foreground = host.querySelector<HTMLElement>('[data-testid="newer-view"]')!;
		assert(Number(foreground.style.zIndex) > Number((detail as HTMLElement).style.zIndex));
		await act(async () => render([turn(900)]));
		assert.equal(statsDetail(), detail);
		assert(!detail.hasAttribute("inert"));
		assert(!detail.hasAttribute("aria-hidden"));

		await act(async () => render([turn(900), { ...turn(0), id: "second", kind: "preparation", messageId: undefined }]));
		assert.match(statsDetail()!.textContent!, /Vorbereitung/);
		assert.equal(cacheRow()?.textContent, "Cache-Trefferquote81.8%", "session totals, not the last request or mean percentages");
		assert.equal(figures(), collapsedSummary);

		for (const turns of [[], [turn(undefined, undefined)], [turn(0)], [turn(0, 900)]]) {
			await act(async () => render(turns));
			assert.equal(cacheRow(), null, "unknown, empty, all-zero and write-only records stay hidden even while expanded");
		}
		await act(async () => render([turn(900)]));
		assert.equal(cacheRow()?.textContent, "Cache-Trefferquote90.0%");
		await act(async () => summary().click());
		assert.equal(statsDetail(), null);
		assert.equal(cacheRow(), null);
		assert.equal(figures(), collapsedSummary);

		await act(async () => summary().click());
		await act(async () => summary().dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
		assert(statsDetail(), "pointerdown on the toggle stays inside");
		await act(async () => host.querySelector('[data-testid="stats-model"]')!.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
		assert.equal(statsDetail(), null, "the sibling model control counts as outside");
		assert.equal(summary().getAttribute("aria-expanded"), "false");

		await act(async () => summary().click());
		await act(async () => document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true })));
		assert.equal(statsDetail(), null, "outside pointer closes the portal");

		await act(async () => summary().click());
		const escape = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(escape, { key: "Escape" });
		await act(async () => summary().dispatchEvent(escape));
		assert.equal(statsDetail(), null, "Escape closes the portal via the interaction layer");
		assert(escape.defaultPrevented);
		assert.equal(summary().getAttribute("aria-expanded"), "false");
	} finally {
		await act(async () => root.unmount()); host.remove(); globalThis.fetch = originalFetch;
	}
});

const originalFetch = globalThis.fetch;
let root: Root | undefined, host: HTMLDivElement | undefined;
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); root = undefined; globalThis.fetch = originalFetch; });

test("compact CLI context is numeric only; effective-window explanation appears only in expanded session metadata", async () => {
	const catalog: ModelCatalogResponse = { models: CLAUDE_CODE_MODELS.map(toModelDto), providers: [],
		slots: { strong: null, cheap: null, vision: null }, defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null } };
	globalThis.fetch = (async (url) => {
		if (url === "/api/models") return Response.json(catalog);
		if (url === "/api/settings") return Response.json({ settings: { models: {} } });
		if (url === "/api/chats/cli-session") return Response.json({ settings: { model: { provider: "claude-code", id: "opus" } } });
		throw new Error(`unexpected request ${url}`);
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	const turn: TurnUsage = { id: "cli-turn", messageId: "cli-message", model: "claude-code:opus", at: "2026-10-28T00:00:00Z", steps: [{ inputTokens: 42000, outputTokens: 1, cacheReadTokens: undefined, cacheWriteTokens: undefined, reasoningTokens: undefined }] };
	const render = (window: { model: string; tokens: number } | null) => root!.render(<StatsBar chatId="cli-session" turns={[turn]} contextTokens={42000} cliContextWindow={window} />);
	await act(async () => render({ model: "claude-code:opus", tokens: 200000 }));
	assert.equal(document.querySelector('[data-testid="stats-context"]')?.textContent, "42k / 200k");
	assert(!document.body.textContent?.includes("auto-compaction"));
	assert.equal(document.querySelector('[data-testid="stats-cost"]')?.textContent, "CLI");
	const summary = document.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!;
	assert(!summary.textContent?.includes("window")); assert(!summary.textContent?.includes("budget"));
	await act(async () => summary.click());
	assert.match(document.querySelector('[data-testid="stats-detail"]')?.textContent ?? "", /Kontextfenster gemäss Claude Code. Bei automatischer Kürzung eventuell kleiner\./);
	assert.equal(document.querySelector('[data-testid="stats-detail"] li > span:last-child > span:last-child')?.textContent, "CLI");
	assert.equal(document.querySelector('[data-testid="stats-context"]')?.textContent, "42k / 200k");
	await act(async () => render(null));
	assert.equal(document.querySelector('[data-testid="stats-context"]')?.textContent, "42k");
	await act(async () => render({ model: "claude-code:sonnet", tokens: 1000000 }));
	assert.equal(document.querySelector('[data-testid="stats-context"]')?.textContent, "42k", "another alias cannot supply this session's denominator");
});

test("Antigravity context labels the native CLI, not Claude Code", async () => {
	const model = modelFromAntigravityOffer({ id: "fixture", name: "Fixture" });
	const catalog: ModelCatalogResponse = { models: [toModelDto(model)], providers: [],
		slots: { strong: null, cheap: null, vision: null }, defaults: null,
		rolePins: { researcher: null, demoBuilder: null, visualMaker: null, extractor: null, auditor: null, sideQuestion: null } };
	globalThis.fetch = (async (url) => {
		if (url === "/api/models") return Response.json(catalog);
		if (url === "/api/settings") return Response.json({ settings: { models: {} } });
		if (url === "/api/chats/agy-session") return Response.json({ settings: { model: { provider: model.provider, id: model.id } } });
		throw new Error(`unexpected request ${url}`);
	}) as typeof fetch;
	host = document.createElement("div"); document.body.append(host); root = createRoot(host);
	await act(async () => root!.render(<StatsBar chatId="agy-session" turns={[]} contextTokens={1000} cliContextWindow={{ model: "antigravity:fixture", tokens: 4000 }} />));
	await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="stats-summary"]')!.click());
	assert.match(document.querySelector('[data-testid="stats-detail"]')?.textContent ?? "", /Kontextfenster gemäss Antigravity\./);
	assert(!document.querySelector('[data-testid="stats-detail"]')?.textContent?.includes("Claude Code"));
});
