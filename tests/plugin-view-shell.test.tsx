import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import { PluginViewScreen } from "../components/plugin-view.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { mountPluginChrome, pluginInfo } from "./helpers/plugin-chrome.tsx";
import { parseHTML } from "linkedom";
import { createInteractionLayers } from "../components/interaction-layers.tsx";
import type { PluginDockableWidgetOptions, PluginFloatingWindowProps, PluginSurfaceProps, PluginSurfaceTarget, PluginUi, PluginWidgetHandle, PluginWidgetOptions } from "../src/core/plugin-ui.ts";
import { findCurrentSurfaceBoundary, findSurfaceBoundary, registerSurfaceBoundary, requireSurfaceBoundary } from "../components/plugin-surface-targets.ts";

(globalThis as Record<string, unknown>).React = React;

describe("plugin view host shell", () => {
	it("uses the shared session-sized title, drag/WCO header without a duplicate sidebar toggle while loading", () => {
		const html = renderToStaticMarkup(<PluginViewScreen pluginId="fixture" viewId="overview" />);
		assert.ok(html.includes("lh-wco-gutter"));
		assert.ok(html.includes("lh-drag"));
		assert.ok(!html.includes('aria-label="Seitenleiste öffnen"'));
		assert.ok(html.includes("font-title text-3xl tracking-tight"));
		assert.ok(html.includes('aria-label="Plugin-Einstellungen"'));
		assert.ok(html.includes("Plugin wird geladen…"));
		assert.ok(!html.includes("text-2xl"));
	});

	it("bounds scrolling below the top bar and keeps surface overlays outside that viewport", () => {
		const { document } = parseHTML(renderToStaticMarkup(<PluginViewScreen pluginId="fixture" viewId="overview" />));
		const viewport = document.querySelector("[data-plugin-view-scroll]"); assert.ok(viewport);
		assert.equal(viewport.className, "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto");
		assert.ok(viewport.querySelector('[role="status"]'));
		assert.equal(viewport.querySelector("header"), null);
		const region = document.querySelector("[data-session-surface-region]"); assert.ok(region);
		assert.equal(region.parentElement, viewport.parentElement);
		assert.equal(viewport.contains(region), false);
		const main = document.querySelector("header")?.parentElement; assert.ok(main);
		const shell = main.parentElement; assert.ok(shell); assert.ok(shell.hasAttribute("data-page-frame"));
		assert.ok(shell.classList.contains("h-dvh"));
		assert.equal(document.querySelector("[data-right-panel]")?.parentElement, shell);
		assert.ok(!main.classList.contains("overflow-y-auto") && !shell.classList.contains("overflow-y-auto"), "the full page is not the scroll owner");
	});

	for (const available of [true, false]) it(`mounts view content, limits top-bar actions to own view and gear opens its settings page (${available ? "update status available" : "update status request fails"})`, async () => {
		let settingsMounts = 0;
		const updateStatus = Promise.withResolvers<Response>();
		const updateRequests: { url: string; method: string }[] = [];
		const f = await mountPluginChrome({ activate(ctx) {
			ctx.registerView({ id: "overview", name: "Fixture overview", mount(container) { container.textContent = "View content"; } });
			ctx.registerAction({ id: "own", name: "Own view action", run() {} });
			ctx.registerAction({ id: "other", name: "Other view action", run() {} });
			ctx.placeAction({ id: "own-top", actionId: "own", location: "top-bar", views: ["overview"] });
			ctx.placeAction({ id: "other-top", actionId: "other", location: "top-bar", views: ["elsewhere"] });
			ctx.registerSettings(container => { settingsMounts++; container.textContent = "Fixture settings content"; });
		} }, <SettingsDialogProvider><PluginViewScreen pluginId="fixture" viewId="overview" /></SettingsDialogProvider>, {
			// An active Community build requires Community On in the host snapshot.
			catalogFetch: async () => Response.json({ plugins: [pluginInfo()], directory: "/in-memory-plugins", communityEnabled: true }),
			fetch: async (input, init) => {
				const url = String(input);
				if (url !== "/api/plugin-catalog/fixture/update") throw new Error("No other requests in the plugin view fixture");
				updateRequests.push({ url, method: init?.method ?? "GET" });
				return updateStatus.promise;
			},
		});
		try {
			assert.equal(f.document.querySelector("h1")?.textContent, "Fixture overview");
			assert.ok(f.document.body.textContent?.includes("View content"));
			assert.ok(f.document.querySelector('[data-plugin-action="fixture/own-top"]'));
			assert.equal(f.document.querySelector('[data-plugin-action="fixture/other-top"]'), null);
			assert.equal(settingsMounts, 0);
			await f.click(f.document.querySelector<HTMLButtonElement>('[aria-label="Plugin-Einstellungen"]')!);
			assert.equal(settingsMounts, 1);
			const page = f.document.querySelector('[data-testid="section-plugin-fixture"]');
			assert.ok(page);
			const text = () => page.textContent ?? "";
			assert.ok(text().includes("Fixture settings content"));
			assert.equal(f.document.querySelector('[data-testid="settings-nav-plugin:fixture"]')?.getAttribute("aria-current"), "true");
			assert.deepEqual(updateRequests, [{ url: "/api/plugin-catalog/fixture/update", method: "GET" }]);
			assert.match(text(), /Updates werden geprüft/);
			await act(async () => {
				if (available) updateStatus.resolve(Response.json({ source: "manual", version: "1.0.0" }));
				else updateStatus.reject(new TypeError("Fixture update status unavailable"));
			});
			assert.ok(page.isConnected && text().includes("Fixture settings content"), "update status is independent of author settings");
			assert.equal(settingsMounts, 1);
			if (available) assert.match(text(), /Manuell installiert/);
			else assert.equal(page.querySelector('[role="alert"]')?.textContent, "Update-Status konnte nicht geprüft werden.");
		} finally { await f.close(); }
	});

	it("unavailable views retain the host shell and home escape", async () => {
		const f = await mountPluginChrome({ activate() {} }, <PluginViewScreen pluginId="fixture" viewId="missing" />);
		try {
			assert.ok(f.document.body.textContent?.includes("Diese Plugin-Ansicht ist nicht verfügbar."));
			assert.equal(f.document.querySelector('a[href="/"]')?.textContent, "Zur Startseite");
			assert.ok(f.document.querySelector('header.lh-wco-gutter [aria-label="Plugin-Einstellungen"]'));
		} finally { await f.close(); }
	});
});

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
export type LegacySurfaceParameterInference = Assert<Equal<Parameters<PluginUi["openSurface"]>, [target: PluginSurfaceTarget, props: PluginSurfaceProps, options: PluginDockableWidgetOptions]>>;
export type TargetlessSurfaceSignature = Assert<PluginUi["openSurface"] extends (props: PluginSurfaceProps, options: PluginWidgetOptions) => PluginWidgetHandle<PluginSurfaceProps> ? true : false>;
export type ExplicitFloatingWindowSignature = Assert<Equal<Parameters<PluginUi["openFloatingWindow"]>, [target: PluginSurfaceTarget, props: PluginFloatingWindowProps, options: PluginDockableWidgetOptions]>>;
export type TargetlessFloatingWindowSignature = Assert<PluginUi["openFloatingWindow"] extends (props: PluginFloatingWindowProps, options: PluginDockableWidgetOptions) => PluginWidgetHandle<PluginFloatingWindowProps> ? true : false>;

const region = '<div data-session-surface-region=""><div data-session-surface-mounts=""></div></div>';
function page(html = region) {
	const { document } = parseHTML(`<!doctype html><html><body><main data-page="">${html}</main></body></html>`);
	return { document, body: document.querySelector<HTMLElement>("[data-page]")! };
}

it("current page pointers are document-local and explicit targets retain their exact boundary", () => {
	const a = page(), b = page();
	const aliveA = new AbortController(), aliveB = new AbortController();
	try {
		const first = registerSurfaceBoundary(a.body, aliveA.signal, createInteractionLayers());
		const second = registerSurfaceBoundary(b.body, aliveB.signal, createInteractionLayers());
		assert.equal(findCurrentSurfaceBoundary(a.document), first); assert.equal(findCurrentSurfaceBoundary(b.document), second);
		assert.equal(requireSurfaceBoundary(first.target), first); assert.equal(requireSurfaceBoundary(second.target), second);
		aliveA.abort();
		assert.equal(findCurrentSurfaceBoundary(a.document), undefined); assert.equal(findSurfaceBoundary(first.target), undefined);
		assert.equal(findCurrentSurfaceBoundary(b.document), second);
	} finally { aliveA.abort(); aliveB.abort(); }
});

it("retiring an old page cannot clear a newer pointer, and losing the current page never falls back to retained older pages", () => {
	const f = page();
	const other = f.document.createElement("main"); other.innerHTML = region; f.document.body.append(other);
	const oldLife = new AbortController(), newLife = new AbortController(), retainedLife = new AbortController(), currentLife = new AbortController();
	try {
		const old = registerSurfaceBoundary(f.body, oldLife.signal, createInteractionLayers());
		const current = registerSurfaceBoundary(other, newLife.signal, createInteractionLayers());
		oldLife.abort(); assert.equal(findCurrentSurfaceBoundary(f.document), current);
		assert.equal(findSurfaceBoundary(old.target), undefined);
		newLife.abort(); assert.equal(findCurrentSurfaceBoundary(f.document), undefined);
		const retained = registerSurfaceBoundary(f.body, retainedLife.signal, createInteractionLayers());
		registerSurfaceBoundary(other, currentLife.signal, createInteractionLayers());
		currentLife.abort();
		assert.equal(findCurrentSurfaceBoundary(f.document), undefined, "no automatic remap to an older still-connected page");
		assert.equal(requireSurfaceBoundary(retained.target), retained, "an explicit token still names only its own live instance");
		const aborted = new AbortController(); aborted.abort();
		const dead = registerSurfaceBoundary(other, aborted.signal, createInteractionLayers());
		assert.equal(findCurrentSurfaceBoundary(f.document), undefined); assert.equal(findSurfaceBoundary(dead.target), undefined);
	} finally { oldLife.abort(); newLife.abort(); retainedLife.abort(); currentLife.abort(); }
});

it("registration eagerly binds only its already-connected direct region with a direct HTMLElement mount slot", () => {
	const valid = page(); const life = new AbortController();
	try {
		const boundary = registerSurfaceBoundary(valid.body, life.signal, createInteractionLayers());
		assert.equal(boundary.stack, valid.body.firstElementChild);
		assert.equal(requireSurfaceBoundary(boundary.target), boundary);
	} finally { life.abort(); }
	for (const html of [
		`<div>${region}</div>`,
		'<div data-session-surface-region=""></div>',
		'<div data-session-surface-region=""><div><div data-session-surface-mounts=""></div></div></div>',
		'<svg data-session-surface-region=""><g data-session-surface-mounts=""></g></svg>',
	]) {
		const f = page(html); const signal = new AbortController();
		try {
			const other = f.document.createElement("main"); other.innerHTML = region; f.document.body.append(other);
			const boundary = registerSurfaceBoundary(f.body, signal.signal, createInteractionLayers());
			assert.equal(boundary.stack, null, `must not capture a nested, malformed, SVG or unrelated page region: ${html}`);
			assert.throws(() => requireSurfaceBoundary(boundary.target), /Surface target is no longer active/);
		} finally { signal.abort(); }
	}
});

it("disconnected page bodies cannot expose a current target or eagerly capture a detached region", () => {
	const f = page(); f.body.remove(); const life = new AbortController();
	try {
		const boundary = registerSurfaceBoundary(f.body, life.signal, createInteractionLayers());
		assert.equal(boundary.stack, null); assert.equal(findCurrentSurfaceBoundary(f.document), undefined);
		assert.equal(findSurfaceBoundary(boundary.target), undefined);
		assert.throws(() => requireSurfaceBoundary(boundary.target), /Surface target is no longer active/);
	} finally { life.abort(); }
});
