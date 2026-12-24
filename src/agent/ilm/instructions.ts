import fs from "node:fs";
import path from "node:path";
import { LEARNER_PRESENTATION_GUIDANCE } from "../ilm-teach-settings.ts";
import { FACTORY_SETTINGS, type ReferenceMode } from "../../core/settings.ts";
import { PATHS } from "../../../config.ts";

// Read-only application resources. An explicit empty start loads the same
// fragments the next actual turn composes for its selected reference mode.
const fragments = new Map<string, string>();
function readIlmFragment(name: string): string {
  let text = fragments.get(name);
  if (text === undefined) {
    text = fs.readFileSync(path.join(PATHS.root, "src", "agent", "prompts", "ilm", name), "utf8").trim();
    fragments.set(name, text);
  }
  return text;
}

const referenceFormats: Record<Exclude<ReferenceMode, "detailed">, string> = {
  compact: "Bei fachlichen Antworten mit verwendeten Fachquellen kompakte Referenzen ausgeben. Je Fundstelle eine kurze Zeile mit Quelle, Seite und Abschnitt. Keine langen Originalauszüge oder wiederholten Formeln. Erkläre nötige Voraussetzungen im Lösungsweg.",
  "on-request": "Nur auf ausdrückliche Nachfrage Referenzen ausgeben. Sonst ohne Referenzblock und ohne R-Nummern antworten. Quellen weiterhin prüfen und externe Ergänzungen kennzeichnen. Auf Nachfrage die Fundstellen und die benötigten Originalstellen mit Bedingungen angeben.",
};

export function referenceReminder(mode: ReferenceMode = FACTORY_SETTINGS.agent.referenceMode): string {
  return mode === "detailed"
    ? "Bei Fachquellen mit **ZSF-Referenzen** beginnen. Nach der Trennlinie bei jedem Gebrauch einer Quelle zwingend dieses Satzmuster verwenden: «Mit **R2** ($E_p=mgh$) ergibt sich …». Direkt nach jeder fettgedruckten R-Nummer muss die Klammer mit der passenden Originalformel, dem Tabellenwert oder dem Originalwortlaut aus dem Block stehen, auch bei erneuter Anwendung. Erst danach übersetzen und einsetzen. Prüfe jede R-Nummer im Lösungsweg auf diese Klammer. Bei offenen Aufgaben, Tipps und TWF hat der Schutz des Lösungswegs Vorrang."
    : "";
}

export function composeIlmSourceInstructions(mode: ReferenceMode = FACTORY_SETTINGS.agent.referenceMode): string {
  const format = mode === "detailed" ? readIlmFragment("21-referenzen.md").replace("{{referenceReminder}}", referenceReminder(mode)) : referenceFormats[mode];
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
