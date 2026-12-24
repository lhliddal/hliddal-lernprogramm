"use client";

import { useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, CircleHelp, X } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { Hint } from "@/components/ui/hint";

const title = "Über Hliddal & Hilfe";
const iconButton = "grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export function LearningGuideButton() {
	const [open, setOpen] = useState(false);
	return <>
		<Hint label={title}>
			<button type="button" aria-label={title} aria-haspopup="dialog" className={iconButton} onClick={() => setOpen(true)}>
				<CircleHelp size={18} aria-hidden />
			</button>
		</Hint>
		{open && <LearningGuide close={() => setOpen(false)} />}
	</>;
}

function Topic({ name, children }: { name: string; children: ReactNode }) {
	return <section className="mt-6 first:mt-0">
		<h3 className="mb-1 font-sans text-xl font-semibold tracking-tight">{name}</h3>
		<p>{children}</p>
	</section>;
}

function Reference({ href, children }: { href: string; children: ReactNode }) {
	return <a className="underline decoration-current/40 underline-offset-4 hover:decoration-current" href={href} target="_blank" rel="noopener noreferrer">
		{children}<ArrowUpRight aria-hidden className="ml-0.5 inline size-3.5 align-baseline" />
	</a>;
}

const topics = [
	{ group: "Das Lernsystem", label: "Die Idee", heading: "Lerne, wie du geprüft wirst.", body: <>
		<p className="text-xl leading-relaxed">Dein Cheat Sheet liegt vor dir. Welche Formel passt zur Aufgabe? Und woran erkennst du, dass du sie hier verwenden darfst?</p>
		<Topic name="Das Prinzip von LearnHarness">Du erklärst, wie du auf deinen Ansatz kommst. Die KI knüpft an dein Vorwissen an und geht auf Lücken im Denkweg ein. Später übst du an neuen Aufgaben, die passende Methode selbst zu erkennen.</Topic>
		<Topic name="Was Hliddal für dein ETH-Studium ergänzt">Du verknüpfst deine Zusammenfassung mit dem Fach und legst fest, wie ihr in der Vorlesung rechnet. So übst du mit den Symbolen, Lösungswegen und Hilfsmitteln, die du auch an der Prüfung brauchst.</Topic>
		<figure className="mt-7 border-l-2 border-foreground/50 pl-5">
			<figcaption className="mb-1.5 font-ui text-sm text-muted-foreground">Mit deinem eigenen Lösungsweg im Chat</figcaption>
			<blockquote className="text-lg">«Prüfe meinen Ansatz mit meiner Zusammenfassung. Falls eine Voraussetzung fehlt, gib mir nur einen Hinweis. Den nächsten Schritt möchte ich selbst finden.»</blockquote>
		</figure>
	</> },
	{ label: "Wie du lernst", heading: "Vom Verstehen zum Anwenden", body: <>
		<Topic name="An Vorwissen anknüpfen">In einer geführten Lektion klärt LearnHarness, was du schon erklären kannst. Darauf baut es den Weg zum Lernziel auf. Wenn ein Schritt unklar bleibt, kann die Lektion dort ansetzen.</Topic>
		<Topic name="Vorhersagen und selbst erklären">Bevor du die Herleitung siehst, kannst du eine Vermutung abgeben. Erkläre auch, warum du so denkst. Bei manchen Fragen gibst du zusätzlich an, wie sicher du bist. So kann die KI auch bei einer richtigen Antwort nachfragen, wenn du geraten hast.</Topic>
		<Topic name="Wissen aktiv abrufen">Eine Formel direkt nach der Erklärung wiederzuerkennen ist leichter, als später selbst auf sie zu kommen. Beim Üben bekommst du deshalb auch Aufgaben, die das passende Verfahren offenlassen.</Topic>
		<Topic name="Ähnliche Fälle unterscheiden">Zwei Aufgaben sehen fast gleich aus, doch eine Bedingung ändert den Lösungsweg. Wenn sich Aufgabentypen abwechseln, musst du die entscheidende Bedingung selbst finden. Bei Schwierigkeiten kann die KI einen Hinweis geben und die Idee später in einer anderen Aufgabe aufgreifen.</Topic>
	</> },
	{ label: "Zusammenfassungen", heading: "Dein Blatt, deine Notation", body: <>
		<p>Ob eigene Zusammenfassung (ZSF), vorgegebene Formelsammlung oder Tabellenwerk – du bestimmst, womit du in jedem Fach übst.</p>
		<Topic name="Die Stelle wiederfinden">Bitte um einen Verweis auf die PDF-Seite und den Abschnitt. Schlage die Stelle selbst nach. Was bedeuten die Indizes? Unter welchen Voraussetzungen gilt die Formel? Unter «Lernen & ILM» wählst du, ob du Fundstellen ausführlich, kompakt oder nur auf Nachfrage siehst.</Topic>
		<Topic name="Deinen Lösungsweg beibehalten">Hinterlege unter «Persönliche Fachanweisungen», wie ihr rechnet. Zum Beispiel «Verwende unsere Vorzeichenkonvention für Arbeit und zeige mir, wenn die Musterlösung eine andere verwendet.»</Topic>
		<Topic name="Dein Cheat Sheet verbessern">Wenn du dieselbe Bedingung immer wieder übersiehst, frag nach einer konkreten Ergänzung. Markiere dafür dein eigenes Blatt als «Selbst bearbeitbar». Bei einer fixen Vorlage kannst du gezielt das Nachschlagen üben.</Topic>
	</> },
	{ label: "Prüfungsvorbereitung", heading: "Eine alte Prüfung durcharbeiten", body: <>
		<Topic name="Zuerst alleine versuchen">Wähle dein Fach und hänge das Aufgabenblatt im Chat an. Lege nur die erlaubten Hilfsmittel bereit. Notiere vor dem Rechnen, woran du den Aufgabentyp erkennst und welche Stelle auf deinem Blatt dazu passt.</Topic>
		<Topic name="Nur so viel Hilfe wie nötig">Fotografiere deinen Versuch und schreibe «Prüfe meinen Ansatz. Gib mir nur einen Hinweis und lass die Rechnung offen.» So bleibt der nächste Schritt bei dir.</Topic>
		<Topic name="Die Ursache finden">Hänge nach dem Versuch auch die Musterlösung an. Frage «Wo weicht mein Weg zum ersten Mal fachlich ab? Welche weiteren Fehler sind nur Folgen davon?»</Topic>
		<Topic name="Ohne Hilfe wiederholen">Lass dir eine ähnliche Aufgabe mit einer veränderten Voraussetzung stellen. Versuche sie unter Zeitdruck mit deinem Blatt zu lösen. Kannst du die Wahl der Formel jetzt selbst begründen?</Topic>
	</> },
	{ group: "Erste Schritte", label: "Einrichtung", heading: "Dein erstes Fach einrichten", body: <>
		<p>Für eine einzelne Frage genügt ein eingerichtetes Modell. Ein Fach lohnt sich, wenn du dieselben Hilfsmittel regelmässig brauchst.</p>
		<Topic name="1. Modell verbinden">Öffne «Einstellungen» und dann «Anbieter». Richte dort die Verbindung zu deinem KI-Anbieter ein.</Topic>
		<Topic name="2. Fach und Hilfsmittel hinterlegen">Lege unter «Fächer & Hilfsmittel» ein Fach an. Wähle «Hilfsmittel hinzufügen» und verknüpfe dein PDF. Gib für jedes Dokument getrennt an, ob du es bearbeiten und an der Prüfung verwenden darfst. Prüfe die Zulassung anhand der aktuellen Prüfungsregeln.</Topic>
		<Topic name="3. Im Chat loslegen">Speichere das Fach. Klicke über dem Eingabefeld auf «Ohne Fach» und wähle es aus. Hänge einzelne Übungen, Vorlesungsfolien oder Prüfungen direkt im Chat an.</Topic>
	</> },
	{ label: "Lernmodi", heading: "Wie viel Hilfe möchtest du?", body: <>
		<p>Im Menü «Lernmodus» über dem Eingabefeld kannst du die Auswahl der Automatik überlassen oder einen Modus selbst wählen.</p>
		<Topic name="ILM · Eine Frage klären">Du bekommst direkte Hilfe zu deiner Frage oder deinem Rechenweg. Sag dazu, ob du nur einen Tipp, eine Korrektur oder die vollständige Lösung möchtest.</Topic>
		<Topic name="Lernen · Ein Thema verstehen">Eine geführte Lektion führt von deinem Vorwissen zum Lernziel. Im Lernmodus kannst du einstellen, wie intensiv die KI dein Vorwissen abfragt und ob sie dein Verständnis zwischendurch prüft.</Topic>
		<Topic name="Üben · Selbst lösen">Du bearbeitest Aufgaben und erhältst Rückmeldung zu deinem Versuch. Zeige auch deine Zwischenschritte, damit die Hinweise dort ansetzen können, wo du hängen bleibst.</Topic>
	</> },
	{ label: "Chatbeispiele", heading: "So kannst du fragen", body: <>
		<Topic name="Die Notation verstehen">«Die Musterlösung verwendet andere Symbole als meine Zusammenfassung. Ordne sie einander zu und zeig mir, wo ich die Definitionen auf meinem Blatt finde.»</Topic>
		<Topic name="Eine Herleitung nachvollziehen">«Bring mir die Fourierreihe aus dieser Vorlesung bei. Ich kenne das Skalarprodukt, verstehe aber noch nicht, woher die Koeffizienten kommen.»</Topic>
		<Topic name="Die Methodenwahl trainieren">«Gib mir zwei ähnliche Integrale, die unterschiedliche Lösungswege brauchen. Lass mich bei jedem zuerst die Methode wählen und meine Wahl begründen.»</Topic>
		<Topic name="Den eigenen Weg prüfen">«Ist mein Ansatz bis zur markierten Zeile gültig? Falls ich etwas übersehen habe, gib mir nur einen Hinweis zur Voraussetzung.»</Topic>
	</> },
	{ group: "Projekt", label: "Hintergrund", heading: "Was steckt hinter Hliddal?", body: <>
		<p>Hliddal baut auf <Reference href="https://github.com/amosblomqvist/learnharness">LearnHarness</Reference> auf, einem Open-Source-Projekt mit über 19’000 Sternen auf GitHub (Stand Dezember 2026).</p>
		<Topic name="Die Grundlage">Von LearnHarness kommen die <Reference href="https://learnharness.ai/">geführten Lektionen und Übungsaufgaben</Reference>. Der Wissensgraph kann Aussagen und ihre Begründungen aus früheren Sitzungen verbinden. Diese Verknüpfungen können später als Ausgangspunkt für neue Aufgaben dienen.</Topic>
		<Topic name="Für den ETH-Alltag angepasst">Hliddal ergänzt die direkte Hilfe im ILM, persönliche Fachanweisungen und Verweise auf deine Hilfsmittel. Welche Konventionen für dich gelten, gibst du mit deinen Dokumenten und Anweisungen vor.</Topic>
		<Topic name="Was die Forschung zeigt">Metaanalysen berichten im Mittel Lernvorteile für <Reference href="https://pubmed.ncbi.nlm.nih.gov/33683913/">aktives Abrufen</Reference> und <Reference href="https://eric.ed.gov/?id=EJ1186664">Selbsterklärungen</Reference>. Beim <Reference href="https://pubmed.ncbi.nlm.nih.gov/31556629/">abwechselnden Üben</Reference> hängt der Nutzen von den Aufgaben ab. Diese Studien untersuchen die Methoden. Wie sich Hliddal auf Prüfungsnoten auswirkt, bleibt offen.</Topic>
	</> },
	{ label: "Datenschutz", heading: "Was passiert mit deinen Daten?", body: <>
		<Topic name="Auf deinem Gerät">Die Desktop-App speichert Sitzungen, Einstellungen und den Wissensgraphen lokal. Verknüpfte PDFs müssen am angegebenen Speicherort verfügbar bleiben.</Topic>
		<Topic name="Beim KI-Anbieter">Wenn du einen externen Anbieter verwendest, erhält er den für die Anfrage benötigten Kontext. Dazu können frühere Nachrichten, persönliche Anweisungen, Bilder und Auszüge aus deinen Unterlagen gehören. Auch Websuche und Diktat können externe Dienste nutzen.</Topic>
		<Topic name="Vor dem Teilen">Entferne persönliche Angaben wie Namen und Matrikelnummern aus Prüfungen. Verwende nur Unterlagen, die du mit dem gewählten Dienst teilen darfst. Prüfe die Datenschutzbedingungen deines Anbieters.</Topic>
	</> },
];

function LearningGuide({ close }: { close: () => void }) {
	const [index, setIndex] = useState(0);
	const heading = useRef<HTMLHeadingElement>(null);
	const current = topics[index]!;
	const next = topics[index + 1];

	return <HostDialog open aria-label={title} onClose={close} headingRef={heading}
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80" }}
		frame={<div className="settings-frame settings-dialog-pop flex h-[min(740px,90dvh)] w-[960px] max-w-[94vw] flex-col overflow-hidden rounded-2xl border border-border bg-card font-sans shadow-2xl max-md:h-[96dvh] max-md:max-w-[96vw]" />}>
		<header className="flex min-h-15 shrink-0 items-center gap-3 border-b border-border/70 px-4 md:min-h-17 md:px-6">
			<h2 className="flex-1 font-title text-xl tracking-tight">{title}</h2>
			<Hint label="Schliessen" binding="escape" side="left">
				<button type="button" className={iconButton} aria-label="Hilfe schliessen" onClick={close}><X size={18} /></button>
			</Hint>
		</header>
		<div className="flex min-h-0 flex-1">
			<nav aria-label="Hilfethemen" className="w-50 shrink-0 overflow-y-auto overscroll-contain border-r border-border/60 bg-background/65 px-3 py-6 md:w-56">
				{topics.map(({ group, label }, i) => <div key={label}>
					{group && <h3 className={"mb-2 px-3 font-ui text-xs uppercase tracking-wider text-muted-foreground" + (i ? " mt-6" : "")}>{group}</h3>}
					<button type="button" aria-current={index === i ? "page" : undefined} onClick={() => setIndex(i)}
						className="mb-0.5 min-h-10 w-full rounded-lg px-3 text-left text-lg text-muted-foreground hover:bg-accent/60 aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-foreground">
						{label}
					</button>
				</div>)}
			</nav>
			<article tabIndex={0} key={index} className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-6 pb-6 text-lg leading-relaxed wrap-anywhere lg:px-10 lg:pt-9">
				<h2 ref={heading} tabIndex={-1} className="mb-5 font-title text-3xl leading-tight tracking-tight text-balance outline-none md:text-4xl">{current.heading}</h2>
				{current.body}
			</article>
		</div>
		<footer className="flex min-h-15 shrink-0 items-center justify-between gap-2 border-t border-border/70 px-4 md:px-6">
			<button type="button" aria-label="Vorheriges Thema" disabled={!index} onClick={() => setIndex(index - 1)} className={iconButton + " disabled:invisible"}><ArrowLeft size={17} /></button>
			<button type="button" onClick={() => next ? setIndex(index + 1) : close()}
				className="flex min-h-10 items-center gap-2 rounded-lg px-3 text-base font-semibold hover:bg-accent">
				{next?.label ?? "Hilfe schliessen"}{next && <ArrowRight size={17} aria-hidden />}
			</button>
		</footer>
	</HostDialog>;
}
