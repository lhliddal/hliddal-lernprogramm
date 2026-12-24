"use client";

import Link from "next/link";
import { NEW_SUBJECT } from "./subject-catalog-ui";
import { useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, CircleHelp, X } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { Hint } from "@/components/ui/hint";

const title = "Hliddal Lernprogramm · Info & Hilfe";
const iconButton = "grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

type GuideActions = {
	openSettings: (section: "keys" | "subjects", row?: string) => void;
	closeSettings?: () => void;
};

export function LearningGuideButton(actions: GuideActions) {
	const [open, setOpen] = useState(false);
	return <>
		<Hint label={title}>
			<button type="button" aria-label={title} aria-haspopup="dialog" className={iconButton} onClick={() => setOpen(true)}>
				<CircleHelp size={18} aria-hidden />
			</button>
		</Hint>
		{open && <LearningGuide {...actions} close={() => { setOpen(false); return "closed"; }} />}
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

const features = [
	{
		name: "Intuitiver Lernmodus (ILM)",
		summary: "Eine einzelne Verständnislücke klären.",
		description: "Markiere die Stelle, an der du den Faden verlierst. Im ILM setzt die Erklärung direkt dort an, ohne vorher dein Vorwissen abzufragen.",
		example: "Warum fällt der zweite Term in der markierten Zeile weg? Erklär mir die Idee dahinter.",
	},
	{
		name: "TWF",
		summary: "Deinen Lösungsweg prüfen und selbst weiterrechnen.",
		description: <>Hänge ein Foto oder einen Screenshot deines aktuellen Lösungswegs an und aktiviere <strong>TWF</strong>. Mit der Stecknadel kannst du TWF für den ganzen Chat fixieren. Einen richtigen Zwischenschritt bestätigt die KI kurz. Bei einem Fehler erklärt sie, welche Regel du verletzt hast, und überlässt dir die Korrektur.<br/><br/>Steht die richtige Endformel schon fest, setzt die KI die Zahlen mit Einheiten ein. Ergänze «nicht ausrechnen», wenn du auch das selbst machen möchtest.</>,
		example: "TWF",
	},
	{
		name: "ZSF-Integration",
		summary: "Mit den Formeln und Symbolen deiner Vorlesung arbeiten.",
		description: "Verknüpfe deine Zusammenfassung (ZSF) unter «Fächer & Hilfsmittel» und wähle das Fach im Chat. Deine Fachanweisungen legen fest, welche Konventionen die KI beim Erklären und Üben berücksichtigen soll.",
		example: "Übersetze die Musterlösung in die Notation meiner ZSF. Welche Symbole entsprechen einander?",
	},
	{
		name: "ZSF-Referenzen",
		summary: "Die verwendete Formel auf deinem Blatt wiederfinden.",
		description: "Lass dir PDF-Seite und Abschnitt zu einem Rechenschritt zeigen. Unter «Lernen & ILM» wählst du, ob du die Fundstellen ausführlich, kompakt oder nur auf Nachfrage siehst.",
		example: "Wo steht die Ausgangsformel in meiner ZSF? Welche Voraussetzung muss ich hier prüfen?",
	},
	{
		name: "Prüfungskorrektur",
		summary: "Fehlerursachen von Folgefehlern unterscheiden.",
		description: "Hänge Aufgabenblatt, eigene Antworten und Musterlösung gemeinsam an. Lass auch abweichende Lösungswege prüfen und markiere richtige Antworten, bei denen du unsicher warst.",
		example: "Korrigiere meine Prüfung aufgabenweise. Wo habe ich jeweils den ersten Fehler gemacht?",
	},
	{
		name: "Visuelle Erklärungen",
		summary: "Zusammenhänge an einer Skizze oder interaktiven Grafik erkunden.",
		description: "Bei räumlichen Fragen kannst du um eine beschriftete Zeichnung bitten. Wenn du wissen willst, wie ein Parameter das Ergebnis verändert, probiere eine interaktive Darstellung aus.",
		example: "Zeig mir an einer Sinuskurve, wie sich Amplitude und Frequenz auswirken. Lass mich beide einzeln verändern.",
	},
	{
		name: "Wissensgraph",
		summary: "Verbindungen zwischen Themen aus früheren Sitzungen entdecken.",
		description: "Im Wissensgraphen kannst du nachvollziehen, welche Aussagen aufeinander aufbauen. Wähle zusammenhängende Inhalte als Ausgangspunkt für eine neue Übung.",
		example: "Gib mir eine Aufgabe, in der ich die beiden ausgewählten Konzepte miteinander verbinden muss.",
	},
];

function Features() {
	return <div className="divide-y divide-border/70 border-y border-border/70">
		{features.map(({ name, summary, description, example }) => (
			<details key={name} className="group">
				<summary title={`Erklärung und Chatbeispiel zu «${name}» ein- oder ausblenden`} className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-lg px-2 py-2 hover:bg-accent/60 [&::-webkit-details-marker]:hidden">
					<span>
						<span className="block font-semibold">{name}</span>
						<span className="block text-base text-muted-foreground">{summary}</span>
					</span>
					<ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground group-open:rotate-180" />
				</summary>
				<div className="px-2 pt-1 pb-5">
					<p>{description}</p>
					<blockquote className="mt-3 border-l-2 border-foreground/40 pl-4">«{example}»</blockquote>
				</div>
			</details>
		))}
	</div>;
}

const actionStyle = "cursor-pointer font-medium underline decoration-current/50 underline-offset-4 hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring";

const topics = [
	{ group: "Das Lernsystem", label: "Willkommen", heading: "Lerne, wie du geprüft wirst.", body: <>
		<p className="text-xl leading-relaxed">Das Hliddal Lernprogramm begleitet dich vom ersten Verständnis eines Konzepts bis zu dem Moment, in dem du eine Prüfungsaufgabe selbständig lösen kannst.</p>
		<p className="mt-4">Ursprünglich habe ich das Lernprogramm für mein eigenes Maschinenbaustudium an der ETH Zürich entwickelt. Du kannst es genauso für andere Studiengänge, Hochschulen und Fächer verwenden.</p>
		<p className="mt-4">Das KI-gestützte Lernprogramm verbindet die Lernpsychologie hinter LearnHarness mit deinen eigenen Fächern und Unterlagen. Du wählst selbst, welchen KI-Zugang du nutzt. Je nach Anbieter können Kosten entstehen.</p>
		<Topic name="Verstehen, üben, anwenden">Vielleicht kannst du einer Herleitung problemlos folgen. Doch würdest du bei einer neuen Aufgabe selbst auf diesen Ansatz kommen? Genau diesen Übergang trainierst du im Lernprogramm.</Topic>
		<ul className="mt-3 list-disc space-y-1.5 pl-5">
			<li><strong>Adaptives Lernen</strong> – Die Lektion setzt dort an, wo dein bisheriges Verständnis aufhört.</li>
			<li><strong>Active Recall</strong> – Du rufst selbst ab, welche Idee dich weiterbringt.</li>
			<li><strong>Scaffolding</strong> – Gezielte Hinweise helfen dir, den nächsten Schritt selbst zu finden.</li>
			<li><strong>Vernetztes Lernen</strong> – Du erkennst, wie eine neue Formel aus bereits bekannten Zusammenhängen folgt.</li>
		</ul>
		<Topic name="Deine Zusammenfassung als Grundlage">Wenn du an der Prüfung ein Cheat Sheet verwenden darfst, lohnt es sich, schon beim Erarbeiten des Stoffs damit zu lernen. Das Lernprogramm kann auf die passende Stelle in deinem Blatt verweisen und den Lösungsweg in der Notation deiner Vorlesung erklären.</Topic>
		<Topic name="Lerne, deine Hilfsmittel zu nutzen">Mit jeder Aufgabe übst du eine Entscheidung, die du an der Prüfung allein treffen wirst. Welche Formel passt hier, wo finde ich sie und woran erkenne ich, dass ihre Voraussetzungen erfüllt sind?</Topic>
	</> },
	{ label: "Wie du lernst", heading: "Vom Verstehen zum Anwenden", body: <>
		<p className="text-xl leading-relaxed">Wenn über einer Serie «Partielle Integration» steht, ist die erste Entscheidung schon gefallen. An der Prüfung steht da vielleicht nur «Berechnen Sie das Integral». Wie lernst du, den Unterschied zu überbrücken?</p>
		<Topic name="An dein Vorwissen anknüpfen">Bei einer geführten Lektion klärt die KI, was du bereits begründen kannst. Kennst du die Produktregel, kann sie mit dir daraus die partielle Integration herleiten. So verbindet <strong>adaptives Lernen</strong> dein Vorwissen mit deinem Ziel. Beim <strong>vernetzten Lernen</strong> wird die bekannte Regel zur Gedächtnisstütze für die neue.</Topic>
		<Topic name="Eine Idee selbst entwickeln">«Was passiert, wenn du beide Seiten der Produktregel integrierst?» Solche <strong>sokratischen Fragen</strong> geben dir Gelegenheit, den nächsten Schritt vorherzusagen. Wenn du anschliessend in eigenen Worten erklärst, warum er funktioniert, merkst du, wo dir noch eine Begründung fehlt. Das heisst <strong>Selbsterklärung</strong>.</Topic>
		<Topic name="Die Methode selbst wählen">Beim <strong>Active Recall</strong> holst du die passende Idee aus dem Gedächtnis. Das kann auch mit offenem Cheat Sheet gelingen. Überlege zuerst, wonach du suchen willst. Beim <strong>Interleaving</strong> wechseln sich Aufgabentypen ab, sodass du etwa zwischen Substitution und partieller Integration entscheiden musst. Welche Eigenschaft des Integranden gibt den Ausschlag?</Topic>
		<Topic name="Mit einem Hinweis weiterkommen">Zeig der KI deinen Versuch. Beim <strong>Scaffolding</strong> richtet sich die Hilfe danach, wo du feststeckst. Ein erster Hinweis könnte lauten «Welcher Faktor wird beim Ableiten einfacher?» Wenn du damit weiterkommst, bleibt die Rechnung ganz bei dir.</Topic>
		<Topic name="Deine Sicherheit einschätzen">Bei manchen Fragen gibst du an, wie sicher du dir bist. Vergleiche deine Einschätzung mit der Rückmeldung. Eine richtige Antwort, bei der du geraten hast, lohnt einen zweiten Blick. Diese Auseinandersetzung mit dem eigenen Denken gehört zur <strong>Metakognition</strong>.</Topic>
		<Topic name="Die Idee in einem neuen Kontext erkennen">Kannst du die Methode auch dann einsetzen, wenn das Integral erst mitten in einer anderen Rechnung auftaucht? Genau das ist <strong>Wissenstransfer</strong>. Bitte im Übungsmodus um eine neue Aufgabe, in der du das Verfahren selbst entdecken musst.</Topic>
	</> },
	{ label: "Features", heading: "Features", body: <Features /> },
	{ label: "Zusammenfassungen", heading: "Deine Zusammenfassung als Grundlage", body: <>
		<p className="text-xl leading-relaxed">Ein gutes Cheat Sheet ist besonders wertvoll, wenn du weisst, wann, wo und wie du es einsetzen kannst.</p>
		<Topic name="Mit den Unterlagen deiner Vorlesung lernen">Verknüpfe deine eigene Zusammenfassung (ZSF), eine vorgegebene Formelsammlung oder ein Tabellenwerk mit dem Fach. Lege unter «Persönliche Fachanweisungen» fest, welche Konventionen und Lösungswege du üben möchtest.</Topic>
		<Topic name="Zwischen Aufgabe und Formel übersetzen">Welche Grösse aus der Aufgabenstellung gehört zu welchem Symbol auf deinem Blatt? Lass dir die Zuordnung an der Originalstelle zeigen. Prüfe dann, welche Angabe in der Aufgabe die Anwendung der Formel erlaubt.</Topic>
		<Topic name="Das Nachschlagen trainieren">Unter «Lernen & ILM» wählst du ausführliche oder kompakte Fundstellen. Sobald du dich besser zurechtfindest, probiere «Nur auf Nachfrage». Suche zuerst selbst und vergleiche deine Wahl anschliessend mit der PDF-Seite und dem Abschnitt, den das Lernprogramm nennt.</Topic>
		<Topic name="Dein Blatt gezielt verbessern">Übersiehst du immer wieder dieselbe Voraussetzung? Bei einem als «Selbst bearbeitbar» markierten Dokument kannst du um einen konkreten Ergänzungsvorschlag bitten. Bei einer fixen Vorlage übst du, welches Stichwort dich zur richtigen Stelle führt.</Topic>
		<Topic name="Meine Zusammenfassungen und Vorlagen">Auf <Reference href="https://garcon-studios.ch/labs/eth-loris-hliddal-zusammenfassungen/">Garçon Studios</Reference> findest du meine Zusammenfassungen aus dem Maschinenbaustudium an der ETH Zürich sowie Vorlagen, mit denen du deine eigenen Zusammenfassungen erstellen kannst. Alles steht dir kostenlos zur Verfügung.</Topic>
	</> },
	{ label: "Prüfungsvorbereitung", heading: "Vom ersten Versuch zur Prüfungsreife", body: <>
		<p className="text-xl leading-relaxed">Wenn du die Musterlösung vor dir hast, wirkt der entscheidende Schritt oft selbstverständlich. Finde heraus, wie weit du ohne ihn kommst.</p>
		<Topic name="Starte unter Prüfungsbedingungen">Wähle dein Fach, hänge eine alte Prüfung an und lege nur die zugelassenen Hilfsmittel bereit. Nimm dir für die erste Aufgabe ein Zeitlimit. Halte fest, an welcher Stelle du zum ersten Mal unsicher wirst.</Topic>
		<Topic name="Hol dir genau dort einen Hinweis">Zeige deinen bisherigen Weg im Chat. Du kannst den Umfang der Hilfe selbst bestimmen.</Topic>
		<blockquote className="mt-3 border-l-2 border-foreground/50 pl-5">«Prüfe meinen Ansatz mit meiner Zusammenfassung. Falls eine Voraussetzung fehlt, gib mir nur einen Hinweis. Den nächsten Schritt möchte ich selbst finden.»</blockquote>
		<Topic name="Finde die Ursache">Hänge nach deinem Versuch die Musterlösung an. Lass prüfen, ob dein alternativer Weg gültig ist. Wo liegt der erste Fehler? Welche späteren Fehler folgen daraus? Hast du die Methode falsch gewählt, die Formel falsch gelesen oder dich verrechnet?</Topic>
		<Topic name="Teste dich an einer neuen Aufgabe">Lass dir eine Variante mit einer veränderten Voraussetzung stellen. Löse sie ohne KI und mit deinem Prüfungsblatt. Kannst du jetzt selbst begründen, ob derselbe Ansatz noch funktioniert?</Topic>
	</> },
	{ group: "Erste Schritte", label: "Einrichtung", heading: "Dein erstes Fach einrichten", body: ({ openSettings, closeSettings }: GuideActions) => <>
		<p>Für eine einzelne Frage genügt ein eingerichtetes Modell. Ein Fach lohnt sich, wenn du dieselben Hilfsmittel regelmässig brauchst.</p>
		<Topic name="1. Modell verbinden">Öffne die <button type="button" title="KI-Anbieter verbinden und verfügbare Modelle einrichten" className={actionStyle} onClick={() => openSettings("keys")}>Anbieter-Einstellungen</button> und verbinde deinen KI-Anbieter.</Topic>
		<Topic name="2. Fach und Hilfsmittel hinterlegen">Unter <button type="button" title="Fach auswählen und zugehörige PDFs verwalten" className={actionStyle} onClick={() => openSettings("subjects")}>Fächer & Hilfsmittel</button> kannst du ein <button type="button" title="Formular für Fachname, Semester und Hilfsmittel öffnen" className={actionStyle} onClick={() => openSettings("subjects", NEW_SUBJECT)}>neues Fach anlegen</button>. Neue Profile starten ohne Fächer. Wähle «Hilfsmittel hinzufügen» und verknüpfe dein PDF als «Zusammenfassung» oder «Tabellenwerk». Gib für jedes Dokument getrennt an, ob du es bearbeiten und an der Prüfung verwenden darfst. Prüfe die Zulassung anhand der aktuellen Prüfungsregeln.</Topic>
		<Topic name="3. Im Chat loslegen">Speichere das Fach und <Link href="/chat/new" onNavigate={closeSettings} className={actionStyle}>öffne einen neuen Chat</Link>. Wähle dein Fach über «Ohne Fach» oberhalb des Eingabefelds aus. Hänge einzelne Übungen, Vorlesungsfolien oder Prüfungen direkt im Chat an.</Topic>
	</> },
	{ label: "Personalisierung", heading: "Mach das Lernprogramm zu deinem eigenen", body: <>
		<p className="text-xl leading-relaxed">Ich habe dieses Lernprogramm ursprünglich für meine eigenen Bedürfnisse entwickelt. Vielleicht lernst du anders oder vermisst eine Funktion, die dir das Studium erleichtern würde.</p>
		<Topic name="An deine Bedürfnisse anpassen">In den Einstellungen kannst du eigene Fächer anlegen, deine Hilfsmittel hinterlegen und mit persönlichen Fachanweisungen festlegen, worauf die KI besonders achten soll. Auch deinen KI-Anbieter und das verwendete Modell kannst du selbst wählen.</Topic>
		<Topic name="Eigene Features entwickeln">Das Hliddal Lernprogramm ist Open Source. Der gesamte Quellcode ist auf <Reference href={process.env.LH_REPOSITORY!}>GitHub</Reference> verfügbar. Du kannst bestehende Funktionen verändern, die Benutzeroberfläche anpassen oder ganz neue Features entwickeln.</Topic>
		<p className="mt-4">Auch wenn du wenig Programmiererfahrung hast, kannst du mithilfe von KI eigene Anpassungen umsetzen.</p>
		<Topic name="Teile deine Ideen mit mir">Wenn du eine besonders gute Idee hast oder selbst etwas entwickelt hast, freue ich mich, wenn du dich bei mir meldest, damit ich es auch bei mir nutzen kann.</Topic>
		<p className="mt-4"><Reference href="https://garcon-studios.ch/#contact">Kontakt aufnehmen</Reference></p>
	</> },
	{ label: "Lernmodi", heading: "Wie viel Hilfe möchtest du?", body: <>
		<p>Im Menü «Lernmodus» über dem Eingabefeld kannst du die Auswahl der Automatik überlassen oder einen Modus selbst wählen.</p>
		<Topic name="ILM · Eine Frage klären">Du bekommst direkte Hilfe zu deiner Frage oder deinem Rechenweg. Sag dazu, ob du nur einen Tipp, eine Korrektur oder die vollständige Lösung möchtest.</Topic>
		<Topic name="Lernen · Ein Thema verstehen">Eine geführte Lektion führt von deinem Vorwissen zum Lernziel. Im Lernmodus kannst du einstellen, wie intensiv die KI dein Vorwissen abfragt und ob sie dein Verständnis zwischendurch prüft.</Topic>
		<Topic name="Üben · Selbst lösen">Du bearbeitest Aufgaben und erhältst Rückmeldung zu deinem Versuch. Zeige auch deine Zwischenschritte, damit die Hinweise dort ansetzen können, wo du hängen bleibst.</Topic>
	</> },
	{ label: "Chatbeispiele", heading: "So kannst du fragen", body: <>
		<p>Wenn die Aufgabe schon im Chat liegt, kannst du direkt an der Stelle nachfragen, an der du hängen bleibst.</p>
		<Topic name="Mit deiner Zusammenfassung im Fach">«Erklär mir 7.3.»</Topic>
		<Topic name="Mit einem Screenshot der Aufgabe">«Welche Winkelgeschwindigkeit ist jetzt relativ zu welchem System? Bitte noch nicht lösen.»</Topic>
		<Topic name="Nach der Erklärung zur Schwingungsgleichung">«Aber woher kommt die Gleichung? Wie komm ich von der Kräftebilanz darauf?»</Topic>
		<Topic name="Mit einem Foto deines bisherigen Lösungswegs">«TWF»</Topic>
		<Topic name="Mitten in der Erklärung zum Nyquist-Kriterium">«Was ist eigentlich L?»</Topic>
	</> },
	{ group: "Projekt", label: "Über das Projekt", heading: "Was steckt hinter dem Hliddal Lernprogramm?", body: <>
		<p className="text-xl leading-relaxed">Wie lässt sich mit KI so lernen, dass du an der Prüfung ohne sie auskommst? Das Lernprogramm verbindet dafür die Lernmethoden von LearnHarness mit deinen eigenen Studienunterlagen.</p>
		<Topic name="LearnHarness bringt die Lernmethodik mit">Die Grundlage ist <Reference href="https://github.com/amosblomqvist/learnharness">LearnHarness</Reference> von Amos Blomqvist und weiteren Mitwirkenden. Es trennt <Reference href="https://learnharness.ai/">geführte Lektionen und selbständiges Üben</Reference>. In der Lektion entwickelst du eine Idee Schritt für Schritt. Beim Üben musst du selbst erkennen, wann du sie brauchst.</Topic>
		<Topic name="Was über eine Lektion hinaus bleibt">Der Wissensgraph kann Aussagen mit ihren Begründungen und den ursprünglichen Sitzungen verbinden. So lässt sich später nachvollziehen, wie eine Erkenntnis aus einer anderen folgt. Neue Lektionen und Aufgaben können diese Verbindungen wieder aufgreifen.</Topic>
		<Topic name="Vom intuitiven Lernmodus zum eigenen Lernprogramm">Während meines Maschinenbaustudiums an der ETH Zürich habe ich den intuitiven Lernmodus (ILM) entwickelt, um mit KI so zu lernen, wie es für mich am besten funktioniert.</Topic>
		<p className="mt-4">Aus dem ursprünglichen ILM-Skill entstand mit LearnHarness als Grundlage das Hliddal Lernprogramm. Damit konnte ich meine bevorzugte Art zu lernen direkt mit meinen Zusammenfassungen, persönlichen Fachanweisungen und der Prüfungsvorbereitung verbinden.</p>
		<Topic name="Programm und Quellcode">Das Hliddal Lernprogramm ist eine freie Weiterentwicklung unter der AGPL-3.0-only, ohne Gewährleistung. Bei <Reference href={process.env.LH_HOMEPAGE!}>Garçon Studios</Reference> findest du die Anleitung. Auf GitHub stehen der <Reference href={process.env.LH_REPOSITORY!}>Quellcode</Reference> und die <Reference href={`${process.env.LH_REPOSITORY}/blob/main/LICENSE`}>Lizenz</Reference>.</Topic>
		<Topic name="Was die Lernpsychologie dazu sagt">Metaanalysen zeigen im Durchschnitt Vorteile, wenn Lernende <Reference href="https://pubmed.ncbi.nlm.nih.gov/33683913/">Wissen aktiv abrufen</Reference> und <Reference href="https://eric.ed.gov/?id=EJ1186664">Zusammenhänge selbst erklären</Reference>. Wie viel <Reference href="https://pubmed.ncbi.nlm.nih.gov/31556629/">abwechselndes Üben</Reference> bringt, hängt vom Lernstoff ab. Bei mathematischen Aufgaben war der Vorteil im Mittel klein. Wie sich das Lernprogramm auf Prüfungsnoten auswirkt, wurde in diesen Studien nicht untersucht.</Topic>
	</> },
	{ label: "Datenschutz", heading: "Was passiert mit deinen Daten?", body: <>
		<Topic name="Auf deinem Gerät">Die Desktop-App speichert Sitzungen, Einstellungen und den Wissensgraphen lokal. API-Schlüssel und Anmeldedaten können unverschlüsselt im Profil liegen. Halte den Profilordner privat. Verknüpfte PDFs müssen am angegebenen Speicherort verfügbar bleiben.</Topic>
		<Topic name="Beim KI-Anbieter">Wenn du einen externen Anbieter verwendest, erhält er den für die Anfrage benötigten Kontext. Dazu können frühere Nachrichten, persönliche Anweisungen, Dateipfade, Bilder und Auszüge aus deinen Unterlagen gehören. Auch Websuche und Diktat können externe Dienste nutzen.</Topic>
		<Topic name="Vor dem Teilen">Entferne persönliche Angaben wie Namen und Matrikelnummern aus Prüfungen. Verwende nur Unterlagen, die du mit dem gewählten Dienst teilen darfst. Prüfe die Datenschutzbedingungen deines Anbieters.</Topic>
	</> },
];

function LearningGuide({ close, openSettings, closeSettings }: GuideActions & { close: () => "closed" }) {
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
				{topics.map(({ group, label, heading }, i) => <div key={label}>
					{group && <h3 className={"mb-2 px-3 font-ui text-xs uppercase tracking-wider text-muted-foreground" + (i ? " mt-6" : "")}>{group}</h3>}
					<button type="button" title={label === "Features" ? "Funktionen mit Anwendungsbeispielen ansehen" : heading} aria-current={index === i ? "page" : undefined} onClick={() => setIndex(i)}
						className="mb-0.5 min-h-10 w-full rounded-lg px-3 text-left text-lg text-muted-foreground hover:bg-accent/60 aria-[current=page]:bg-accent aria-[current=page]:font-semibold aria-[current=page]:text-foreground">
						{label}
					</button>
				</div>)}
			</nav>
			<article tabIndex={0} key={index} className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-6 pb-6 text-lg leading-relaxed wrap-anywhere lg:px-10 lg:pt-9">
				<h2 ref={heading} tabIndex={-1} className="mb-5 font-title text-3xl leading-tight tracking-tight text-balance outline-none md:text-4xl">{current.heading}</h2>
				{typeof current.body === "function" ? current.body({
					openSettings: (section, row) => { if (!closeSettings) close(); openSettings(section, row); },
					closeSettings: () => { close(); closeSettings?.(); },
				}) : current.body}
			</article>
		</div>
		<footer className="flex min-h-15 shrink-0 items-center justify-between gap-2 border-t border-border/70 px-4 md:px-6">
			<button type="button" title={topics[index - 1]?.heading} aria-label="Vorheriges Thema" disabled={!index} onClick={() => setIndex(index - 1)} className={iconButton + " disabled:invisible"}><ArrowLeft size={17} /></button>
			<button type="button" title={next ? `Weiter zu «${next.label}»` : "Zurück zur App"} onClick={() => next ? setIndex(index + 1) : close()}
				className="flex min-h-10 items-center gap-2 rounded-lg px-3 text-base font-semibold hover:bg-accent">
				{next?.label ?? "Hilfe schliessen"}{next && <ArrowRight size={17} aria-hidden />}
			</button>
		</footer>
	</HostDialog>;
}
