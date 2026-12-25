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
    ? "Im Lösungsweg bei jedem R-Verweis, auch bei erneuter Anwendung, direkt nach der fettgedruckten Kennung in Klammern die verwendete Originalformel, den Wert mit Einheit oder den genauen Wortlaut angeben. «Mit **R2** ($E_p=mgh$) ergibt sich …». Erst dann übersetzen und einsetzen. Bei offenen Aufgaben, Tipps und TWF hat der Schutz des Lösungswegs Vorrang. Eine Rückfrage zum eigenen Ansatz nur klären, nicht fertig rechnen."
    : "";
}

/** Replaces the reference cue for one bounded ILM request. The limits
 * themselves live in 25-wegpruefung.md. */
export const LIMITED_HELP_REMINDER = "Dieser Auftrag verlangt nur begrenzte Hilfe. Dafür gelten die Regeln unter «Hilfe zum eigenen Lösungsweg».";

/** Sent only while the chat still has its provisional title. */
export const CHAT_TOPIC_REMINDER = "Sobald das Lernthema aus der Anfrage oder den Aufgabenbildern klar ist, rufe vor der Antwort einmal set_chat_topic auf. Bei unklarem Thema warte auf weitere Angaben. Nur das konkrete Thema in wenigen Worten, etwa «Regelbarkeit linearer Systeme». Ohne Fachkürzel, Semester, Prüfungsjahr, Kapitel-, Serien- oder Aufgabennummer. Keine Dateinamen oder persönlichen Daten. Erwähne die Benennung nicht.";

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
