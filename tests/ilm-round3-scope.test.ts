import test from "node:test";
import assert from "node:assert/strict";
import { helpIntent, learningRequest } from "../src/core/ilm-routing.ts";

test("A/B: bounded help applies to prefix and suffix requests", () => {
  for (const text of [
    "Stimmt das so?", "TWF", "Hier ist mein Weg, TWF",
    "Korrigiere meinen Lösungsweg, TWF", "Bitte nicht lösen, nur ein Tipp.",
    "Gib mir einen Hinweis",
  ]) {
    assert.equal(helpIntent(text), "hint", text);
    assert.equal(learningRequest(text), "twf", text);
  }
});

test("B/C: full correction is distinct from theory and bounded help", () => {
  for (const text of ["Korrigiere meinen Lösungsweg", "Korrigiere jetzt den ganzen Versuch", "Korrigiere bis B1", "Korrigiere die Prüfung"]) {
    assert.equal(helpIntent(text), "correct", text);
  }
  for (const text of ["Stimmt das so, dass die Masse konstant ist?", "Wie löse ich das ohne Taschenrechner?", "Was bedeutet TWF?", "Warum ist das ein Tipp?"]) {
    assert.equal(helpIntent(text), undefined, text);
  }
});

test("B: only explicit unquoted release reveals the solution", () => {
  assert.equal(helpIntent("Löse vollständig"), "reveal");
  assert.equal(helpIntent("Zeige mir die vollständige Lösung."), "reveal");
  assert.equal(helpIntent("Bitte nicht lösen"), "hint");
  assert.equal(helpIntent("Wo anfangen?"), "entry");
  for (const text of ["Löse nicht vollständig", 'Löse "nicht" vollständig', "«Löse vollständig»", "Korrigiere meinen Weg ohne TWF"]) {
    assert.notEqual(helpIntent(text), "reveal", text);
    assert.notEqual(helpIntent(text), "hint", text);
  }
  assert.equal(helpIntent("Löse vollständig, TWF"), "hint");
});
