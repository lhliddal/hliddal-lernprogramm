import test from "node:test";
import assert from "node:assert/strict";
import { learningRequest } from "../src/core/ilm-routing.ts";

test("A/B: bounded help applies to prefix and suffix requests", () => {
  for (const text of [
    "Stimmt das so?", "a = Δv / Δt. Stimmt das so?", "TWF", "Hier ist mein Weg, TWF",
    "Korrigiere meinen Lösungsweg, TWF", "Bitte nicht lösen, nur ein Tipp.",
    "Gib mir einen Hinweis",
  ]) {
    assert.equal(learningRequest(text).help, "hint", text);
  }
});

test("B/C: full correction is distinct from theory and bounded help", () => {
  for (const text of ["Korrigiere meinen Lösungsweg", "Korrigiere jetzt den ganzen Versuch", "Korrigiere bis B1", "Korrigiere die Prüfung"]) {
    assert.equal(learningRequest(text).help, "correct", text);
  }
  for (const text of ["Stimmt das so, dass die Masse konstant ist?", "Wie löse ich das ohne Taschenrechner?", "Was bedeutet TWF?", "Warum ist das ein Tipp?"]) {
    assert.equal(learningRequest(text).help, undefined, text);
  }
});

test("B: only explicit unquoted release reveals the solution", () => {
  assert.equal(learningRequest("Löse vollständig").help, "reveal");
  assert.equal(learningRequest("Zeige mir die vollständige Lösung.").help, "reveal");
  assert.equal(learningRequest("Bitte nicht lösen").help, "hint");
  assert.equal(learningRequest("Wo anfangen?").help, "entry");
  for (const text of ["Löse nicht vollständig", 'Löse "nicht" vollständig', "«Löse vollständig»", "Korrigiere meinen Weg ohne TWF"]) {
    assert.notEqual(learningRequest(text).help, "reveal", text);
    assert.notEqual(learningRequest(text).help, "hint", text);
  }
  assert.equal(learningRequest("Löse vollständig, TWF").help, "hint");
});
