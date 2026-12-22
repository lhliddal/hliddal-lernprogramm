import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { HybridControls, HYBRID_DEFAULTS } from "../components/hybrid-controls.tsx";

test("hybrid controls expose native learning choices without starting work", () => {
	const html = renderToStaticMarkup(<HybridControls value={HYBRID_DEFAULTS} onChange={() => { throw Error("unexpected change"); }} onIsolate={() => { throw Error("unexpected navigation"); }} />);
	for (const text of ["Automatisch", "ILM", "Teach", "Practice", "Vorwissensdiagnose", "Verständnisprüfungen", "Neuen isolierten Chat öffnen"]) assert.ok(html.includes(text), text);
	assert.match(html, /value="auto" selected/);
	assert.match(html, /value="active" selected/);
	assert.match(html, /value="adaptive" selected/);
});

test("isolated sessions identify isolation", () => {
	const html = renderToStaticMarkup(<HybridControls value={HYBRID_DEFAULTS} isolated onChange={() => {}} onIsolate={() => {}} />);
	assert.ok(html.includes("Isolierte Sitzung"));
});
