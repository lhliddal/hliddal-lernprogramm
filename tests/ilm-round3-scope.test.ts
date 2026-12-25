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
  for (const text of [
    "warum ist mein vorzeichen falsch, twf", "was ist hier falsch? TWF", "Was ist hier falsch\nTWF",
    "Was ist hier falsch, TWF `/tmp/versuch.pdf`", "Erklär mir meinen Fehler, TWF",
    "Warum ist das falsch? TWF bitte", "Warum ist mein Vorzeichen falsch (TWF)",
  ]) assert.equal(learningRequest(text).help, "hint", text);
  for (const text of ["erklär mir twf", "Was bedeutet TWF", "Wie funktioniert TWF?", "Warum ist mein Vorzeichen falsch, ohne TWF"])
    assert.deepEqual(learningRequest(text), { mode: "ilm" }, text);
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

test("printed task text never limits help, while real requests for a tip do", () => {
  for (const text of [
    "Ein Wagen rollt. Hinweis: Energiesatz benutzen. Berechne v.",
    "Hinweis: Reibung vernachlässigen.\nBerechne v.", "Tipp: Energiesatz. Berechne v.",
    "Berechne v.\nHinweis\nDer Energiesatz gilt.", "Berechne v (Hinweis: Energiesatz).", "Berechne v. Tipp 1: Energiesatz.",
    "Berechne v. Hinweis zu b) Der Energiesatz gilt.", "Hinweis zu Aufgabe 2: g = 10 m/s². Berechne v.",
    "Berechne v. Ein Hinweis: Energiesatz.", "Berechne v. Hinweis – Energiesatz.",
    "Berechne v.\nHinweis. Der Energiesatz gilt.", "Das Vorzeichen gibt einen Hinweis auf die Richtung. Berechne v.",
    "Einen Hinweis finden Sie im Skript. Berechne v.", "Berechne v. Hinweis bitte beachten.",
    "Stelle die DGL auf, aber nicht lösen.", "Die Gleichung ist nicht lösbar. Begründe.",
    "Ein Student behauptet, die Kraft sei null. Ist das richtig?",
    "Kannst du mir den Hinweis erklären?", "twf war gut, jetzt löse vollständig", "Danke fürs TWF, jetzt löse vollständig",
  ]) assert.equal(learningRequest(text).help, undefined, text);
  for (const text of [
    "nur ein tipp", "gib mir einen hinweis", "Tipp?", "F = m · a, nur Tipp", "Bitte nicht lösen, nur ein Tipp.",
    "Bitte nicht lösen, nur ein Tipp. F = m / a", "Hinweis bitte", "Tipp zu Aufgabe 3", "Tipp zu b)",
    "Bitte einen Tipp zu a) geben", "Einen kleinen Tipp zu b) brauche ich",
    "Aussage b) ist falsch, weil det = 0. Ist das richtig?", "Ich behaupte F = 0. Ist das richtig?",
    "Kann ich einen Tipp haben?", "Gibt es einen Tipp dazu?", "Ein Tipp wäre super", "Gib mir einen Tipp: wo liegt der Fehler?",
    "Gib mir einen Hinweis auf den Fehler", "Nur ein Tipp\nF = m · a", "Mein Kollege sagt 6 N, stimmt das so?", "Kannst du mir einen kleinen Tipp geben?",
    "Ich brauche einen Hinweis", "v = 3 ein tipp bitte", "Mein Weg: F = ma. Ein Tipp zum nächsten Schritt?", "Wie löse ich das? Nur ein Tipp",
    "Ein Wagen rollt. Hinweis: Energiesatz benutzen. Berechne v.\nNur ein Tipp bitte",
    "v = 3 m/s. Ist das richtig?", "TWF\nwar mein Ansatz richtig?", "TWF zu Aufgabe 3: v = 3 m/s",
  ]) assert.equal(learningRequest(text).help, "hint", text);
});
