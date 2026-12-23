import fs from "node:fs";
import path from "node:path";
import { LEARNER_PRESENTATION_GUIDANCE } from "../ilm-teach-settings.ts";
import { FACTORY_SETTINGS, type ReferenceMode } from "../../core/settings.ts";
import { PATHS } from "../../../config.ts";

/** Personal ILM rules stay independent of the native teaching doctrine. */
function readIlmFragment(name: string): string {
  return fs.readFileSync(path.join(PATHS.root, "src", "agent", "prompts", "ilm", name), "utf8").trim();
}

const referenceFormats: Record<ReferenceMode, string> = {
  detailed: `Sobald du Fachquellen verwendest, beginne auch Kurzantworten mit dem Block für ausführliche Referenzen. Verbindliches Markdown-Muster:

**ZSF-Referenzen**

### Dokumentname

#### R1 — 2.1 Newtons zweites Gesetz · *PDF-S. 4*
*Originaluntertitel*

$$
\\mathbf F=m\\mathbf a
$$

Konstante Masse im Inertialsystem.

---

Mit **R1** ($\\mathbf F=m\\mathbf a$) ergibt sich für die Beschleunigung $\\mathbf a=\\mathbf F/m$.

Je Dokument einmal ###, je Fundstelle #### mit Kapitelnummer, Kapitelname und Seite. Untertitel nur falls vorhanden. Fehlt die Bezeichnung, schreibe «Kapitel/Abschnitt in der Quelle nicht bezeichnet». Übernimm die benötigten Definitionen, Methoden und Formeln samt Bedingungen unverändert. Setze auch zitierte Formeln als LaTeX, zentrale Gleichungen freistehend zwischen $$.

Im Lösungsweg belege jeden quellenbasierten Schritt wie im Beispiel. Hinter jedes **R1**, **R2** usw. gehört unmittelbar in Klammern die verwendete Originalformel als Inline-Mathematik oder der verwendete Wortlaut, nicht der Titel. Passe nur Variablennamen an. Einsetzungen und Umformungen folgen danach.`,
  compact: "Bei fachlichen Antworten mit verwendeten Fachquellen kompakte Referenzen ausgeben. Je Fundstelle eine kurze Zeile mit Quelle, Seite und Abschnitt. Keine langen Originalauszüge oder wiederholten Formeln. Erkläre nötige Voraussetzungen im Lösungsweg.",
  "on-request": "Nur auf ausdrückliche Nachfrage Referenzen ausgeben. Sonst ohne Referenzblock und ohne R-Nummern antworten. Quellen weiterhin prüfen und externe Ergänzungen kennzeichnen. Auf Nachfrage die Fundstellen und die benötigten Originalstellen mit Bedingungen angeben.",
};

export function composeIlmSourceInstructions(mode: ReferenceMode = FACTORY_SETTINGS.agent.referenceMode): string {
  return readIlmFragment("20-quellen.md").replace("{{referenceFormat}}", () => referenceFormats[mode]);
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
