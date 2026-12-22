import { test } from "node:test";
import assert from "node:assert/strict";
import { composeIlmInstructions, composeIlmSourceInstructions } from "../src/agent/ilm/instructions.ts";

test("ILM composition includes personal guidance and shared source rules", () => {
  const full = composeIlmInstructions();
  assert.ok(full.includes(composeIlmSourceInstructions()));
  for (const phrase of ["TWF", "symbolische Endformel", "ZSF-Referenzen", "Mechanik"]) assert.ok(full.includes(phrase), phrase);
  assert.match(full, /Keine ungefragten.*Verständnischecks/);
});
