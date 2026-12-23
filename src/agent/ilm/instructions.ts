import fs from "node:fs";
import path from "node:path";
import { LEARNER_PRESENTATION_GUIDANCE } from "../ilm-teach-settings.ts";
import { FACTORY_SETTINGS, type ReferenceMode } from "../../core/settings.ts";
import { PATHS } from "../../../config.ts";

/** Personal ILM rules stay independent of the native teaching doctrine. */
function readIlmFragment(name: string): string {
  return fs.readFileSync(path.join(PATHS.root, "src", "agent", "prompts", "ilm", name), "utf8").trim();
}

const referenceFormats: Record<Exclude<ReferenceMode, "detailed">, string> = {
  compact: "Bei fachlichen Antworten mit verwendeten Fachquellen kompakte Referenzen ausgeben. Je Fundstelle eine kurze Zeile mit Quelle, Seite und Abschnitt. Keine langen Originalauszüge oder wiederholten Formeln. Erkläre nötige Voraussetzungen im Lösungsweg.",
  "on-request": "Nur auf ausdrückliche Nachfrage Referenzen ausgeben. Sonst ohne Referenzblock und ohne R-Nummern antworten. Quellen weiterhin prüfen und externe Ergänzungen kennzeichnen. Auf Nachfrage die Fundstellen und die benötigten Originalstellen mit Bedingungen angeben.",
};

export function composeIlmSourceInstructions(mode: ReferenceMode = FACTORY_SETTINGS.agent.referenceMode): string {
  const format = mode === "detailed" ? readIlmFragment("21-referenzen.md") : referenceFormats[mode];
  return readIlmFragment("20-quellen.md") + "\n\n" + format;
}

export function composeIlmInstructions(mode?: ReferenceMode): string {
  return [LEARNER_PRESENTATION_GUIDANCE, readIlmFragment("10-lernen.md"), composeIlmSourceInstructions(mode), readIlmFragment("25-wegpruefung.md"), readIlmFragment("30-aufgaben.md")].join("\n\n---\n\n");
}

/** Reuse the same limits in the native practice dock. Only the card
 * ownership and its private solution are specific to Practice. */
export function composePracticeHelpGuidance(): string {
  return [
    "Prüfe den eigenen Versuch zur offenen Aufgabe nach den folgenden Regeln. Lass die Karte offen. Rechne vom gezeigten Ansatz aus und behalte die hinterlegte Musterlösung für dich.",
    readIlmFragment("25-wegpruefung.md"),
  ].join("\n\n");
}
