import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { HybridControls, HYBRID_DEFAULTS } from "../components/hybrid-controls.tsx";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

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
		await fixture.click(button("Lernmodus · Auto"));
		const html = fixture.document.body.innerHTML;
		for (const text of ["Automatisch", "ILM", "Teach", "Practice", "Vorwissensdiagnose", "Verständnisprüfungen", "Neuen isolierten Chat öffnen"]) assert.ok(html.includes(text), text);
		assert.deepEqual([...fixture.document.querySelectorAll('[role="dialog"] select')].map(s => (s as HTMLSelectElement).value), ["auto", "active", "adaptive"]);
	} finally { await fixture.close(); }
});

test("isolated sessions identify isolation", () => {
	const html = renderToStaticMarkup(<HybridControls value={HYBRID_DEFAULTS} isolated onChange={() => {}} onIsolate={() => {}} />);
	assert.ok(html.includes("Isoliert · Lernmodus"));
	assert.ok(!html.includes("Hilfsmittel"));
});
