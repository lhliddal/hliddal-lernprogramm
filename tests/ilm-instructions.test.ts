import { test } from "node:test";
import assert from "node:assert/strict";
import { composeIlmInstructions, composeIlmSourceInstructions } from "../src/agent/ilm/instructions.ts";

test("ILM composition includes personal guidance and shared source rules", () => {
  const full = composeIlmInstructions();
  assert.ok(full.includes(composeIlmSourceInstructions()));
  for (const phrase of ["TWF", "symbolische Endformel", "ZSF-Referenzen", "selbst bearbeitbar"]) assert.ok(full.includes(phrase), phrase);
  assert.match(full, /Keine ungefragten.*Verständnischecks/);
});


test("source format follows the selected mode in ILM and native roles", () => {
  for (const [mode, marker] of [["detailed", "ausführliche Referenzen"], ["compact", "kompakte Referenzen"], ["on-request", "Nur auf ausdrückliche Nachfrage"]] as const) {
    const rules = composeIlmSourceInstructions(mode);
    assert.ok(composeIlmInstructions(mode).includes(rules));
    assert.ok(rules.includes(marker));
    assert.doesNotMatch(rules, /Mechanik|Thermodynamik|Elektrotechnik|{{referenceFormat}}/);
  }
});
