import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { HybridControls, HYBRID_DEFAULTS } from "../components/hybrid-controls.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";
import React, { act } from "react";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SubjectsSection } from "../components/settings/subjects-section.tsx";
import type { Subject } from "../src/core/subjects.ts";

(globalThis as Record<string, unknown>).React = React;

test("subject sources and learning options open independently without starting work", async () => {
	const fixture = await mountPluginChrome({ activate() {} },
		<HybridControls value={{ ...HYBRID_DEFAULTS, subject: "thermo" }} onChange={() => { throw Error("unexpected change"); }} onIsolate={() => { throw Error("unexpected navigation"); }} />,
		{ fetch: async () => Response.json([{ id: "thermo", title: "Thermo", semester: "HS", sources: [
			{ label: "Wasser · A-1 bis A-6", available: true, exam: "allowed" },
			{ label: "Offizielle Formelsammlung · zusätzlich zur eigenen ZSF abgegeben", available: true, exam: "provided" },
		] }]) });
	try {
		const button = (label: string) => [...fixture.document.querySelectorAll("button")].find(b => b.textContent?.startsWith(label))!;
		await fixture.click(button("Hilfsmittel (2)"));
		assert.deepEqual([...fixture.document.querySelectorAll('[role="dialog"] li')].map(li => li.textContent), ["✓ Wasser · A-1 bis A-6", "✓ Offizielle Formelsammlung"]);
		await fixture.click(button("Hilfsmittel (2)"));
		await fixture.click(button("Auto"));
		const html = fixture.document.body.innerHTML;
		for (const text of ["Automatisch", "ILM", "Lernen", "Üben", "Vorwissensdiagnose", "Verständnisprüfungen", "Neuen isolierten Chat öffnen"]) assert.ok(html.includes(text), text);
		assert.deepEqual([...fixture.document.querySelectorAll('[role="dialog"] select')].map(s => (s as HTMLSelectElement).value), ["auto", "active", "adaptive"]);
	} finally { await fixture.close(); }
});

test("isolated sessions identify isolation", () => {
	const html = renderToStaticMarkup(<HybridControls value={HYBRID_DEFAULTS} isolated onChange={() => {}} onIsolate={() => {}} />);
	assert.ok(html.includes("Isoliert · Auto"));
	assert.ok(!html.includes("Hilfsmittel"));
});

const legacy: Subject = { id: "original", title: "Dynamics", semester: "HS", sources: [{ label: "Meine ZSF", path: "/original.pdf", kind: "typst" }] };
test("catalog edits preserve legacy IDs and source readers; archive and restore refresh other open pickers", async () => {
	let subjects = [legacy], revision = 0;
	const fixture = await mountPluginChrome({ activate() {} }, <>
		<SubjectsSection initialRow={legacy.id}/>
		<HybridControls value={HYBRID_DEFAULTS} onChange={() => {}} onIsolate={() => {}}/>
	</>, { fetch: async (url, init) => {
		if (String(url) === "/api/subjects") return Response.json(subjects);
		if (init?.method === "PUT") {
			const body = JSON.parse(String(init.body));
			assert.equal(body.revision, String(revision));
			subjects = body.subjects;
			revision++;
		}
		return Response.json({ subjects, revision: String(revision), availability: { "/original.pdf": true } });
	} });
	try {
		const doc = fixture.document;
		const button = (label: string) => doc.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
		const selectable = () => doc.querySelector('select[aria-label="Fach"] option[value="original"]');
		await act(async () => { doc.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		assert.deepEqual(subjects[0]?.sources, legacy.sources);
		assert.equal(subjects[0]?.id, "original");
		await fixture.click(button("Dynamics archivieren"));
		assert.equal(subjects[0]?.archived, true);
		assert.equal(selectable(), null);
		await fixture.click(button("Dynamics wiederherstellen"));
		assert.equal(subjects[0]?.archived, false);
		assert.ok(selectable());
	} finally { await fixture.close(); }
});

test("a conflicting save keeps the open subject and offers an explicit reload", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <SubjectsSection initialRow="original"/>, { fetch: async (_url, init) =>
		init?.method === "PUT" ? Response.json({ error: "Fachliste geändert" }, { status: 409 })
			: Response.json({ subjects: [legacy], availability: {}, revision: "v1" }) });
	try {
		await act(async () => { fixture.document.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		assert.equal(fixture.document.querySelector('[role="alert"]')?.textContent, "Fachliste geändert");
		assert.ok(fixture.document.querySelector("form"));
		assert.match(fixture.document.body.textContent!, /Entwurf verwerfen und aktuellen Stand laden/);
	} finally { await fixture.close(); }
});

test("unfinished source entries survive switching settings sections and explicit discard clears them", async () => {
	const fixture = await mountPluginChrome({ activate() {} }, <SubjectsSection initialRow="@new"/>, {
		fetch: async () => Response.json({ subjects: [], availability: {}, revision: "v1" }),
	});
	try {
		const button = (text: string) => [...fixture.document.querySelectorAll("button")].find(b => b.textContent?.trim() === text)!;
		await fixture.click(button("Hilfsmittel hinzufügen"));
		assert.deepEqual(fixture.document.querySelector("form select")?.textContent, "ZusammenfassungTabellenwerk");
		assert.doesNotMatch(fixture.document.body.textContent!, /Materialordner/);
		await fixture.render(<div/>);
		await fixture.render(<SubjectsSection/>);
		await fixture.click(button("Neues Fach · Entwurf fortsetzen"));
		assert.ok(fixture.document.querySelector('[placeholder="z. B. Formelsammlung"]'));
		await fixture.click(button("Entwurf verwerfen"));
		assert.ok(button("Erstes Fach hinzufügen"));
	} finally { await fixture.close(); }
});

test("first course can be added from an empty chat picker without a semester", async () => {
	let subjects: Subject[] = [];
	const fixture = await mountPluginChrome({ activate() {} }, <SettingsDialogProvider>
		<HybridControls value={HYBRID_DEFAULTS} onChange={() => assert.fail("creation must not switch the chat")} onIsolate={() => {}}/>
	</SettingsDialogProvider>, { fetch: async (url, init) => {
		if (String(url) === "/api/settings") return Response.json({ settings: null });
		if (String(url) === "/api/subjects") return Response.json(subjects);
		if (init?.method === "PUT") subjects = JSON.parse(String(init.body)).subjects;
		return Response.json({ subjects, revision: "v1", availability: {} });
	} });
	try {
		const doc = fixture.document;
		const picker = doc.querySelector<HTMLSelectElement>('select[aria-label="Fach"]')!;
		await act(async () => {
			picker.options[1]!.selected = true;
			picker.dispatchEvent(new window.Event("change", { bubbles: true }));
		});
		const input = doc.querySelector<HTMLInputElement>('[data-testid="section-subjects"] input')!;
		assert.ok(input);
		// Linkedom omits the browser's default input type needed for the React fallback.
		Object.assign(input, { type: "text", selectionStart: 0, selectionEnd: 0 });
		await act(async () => {
			input.focus();
			Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "Pflanzenphysiologie");
			input.dispatchEvent(new window.Event("keyup", { bubbles: true }));
		});
		await act(async () => { input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
		assert.equal(subjects[0]?.title, "Pflanzenphysiologie");
		assert.equal(subjects[0]?.semester, "");
		assert.equal(picker.options[1]!.textContent, "Pflanzenphysiologie");
	} finally { await fixture.close(); }
});
