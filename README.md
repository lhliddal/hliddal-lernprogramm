# Hliddal Lernprogramm

Eine kostenlose Desktop-App zum Verstehen, Üben und Prüfen eigener Lösungswege. Du bringst deinen KI-Zugang und deine Unterlagen mit. Je nach Modell und Anbieter können Kosten entstehen. Die App ist eine unabhängige Weiterentwicklung von [LearnHarness](https://github.com/amosblomqvist/learnharness) von Amos Blomqvist und weiteren Mitwirkenden.

[Anleitung und Downloads bei Garçon Studios](https://garcon-studios.ch/labs/eth-loris-hliddal-zusammenfassungen/#lernprogramm) · [Releases und Quellstände](https://github.com/lhliddal/hliddal-lernprogramm/releases) · [Lizenz](LICENSE)

## Installation

Sobald beide Installer einer Version bereitstehen, verlinkt die Archivkarte auf das GitHub-Release. Prüfe dort die Version, den Quellstand und die Dateinamen.

- **macOS mit Apple Silicon** — Öffne `Hliddal-Lernprogramm-macOS-arm64.dmg` und ziehe die App in «Programme». Sie ist ad hoc signiert und von Apple nicht notarisiert. macOS kann den Start blockieren.
- **Windows x64** — Starte `Hliddal-Lernprogramm-Windows-x64.exe`. Der Installer ist unsigniert. Windows kann einen unbekannten Herausgeber melden oder die Ausführung blockieren.

Die App meldet neue Versionen und verlinkt die passende Installationsdatei. Schliesse nach dem Download die App und ersetze die bisherige Installation. Dein Lernprofil liegt separat. «Später» pausiert den Hinweis für eine Woche. Unter «Einstellungen → Allgemein» findest du die Versionsnummer, kannst selbst suchen und die Hinweise abschalten. Version 0.9.9 und ältere enthalten diesen Hinweis noch nicht.

## Die erste Aufgabe

1. Verbinde unter **Einstellungen → Anbieter** einen eigenen API-Schlüssel, einen unterstützten Abo-Zugang oder einen [kompatiblen Modellserver](docs/custom-providers.md). Wähle die Modelle für deine Aufgaben. Für einen Chat brauchst du kein Garçon-Konto.
2. Erstelle unter **Fächer & Hilfsmittel** ein eigenes Fach. Semester und Fachanweisungen sind optional. Mit «Hilfsmittel hinzufügen» verknüpfst du PDFs als Zusammenfassung oder Tabellenwerk. Halte pro Dokument fest, ob du es bearbeiten und an einer Prüfung verwenden darfst. Massgeblich sind die Prüfungsregeln.
3. Wähle im Chat das Fach oder «Ohne Fach». Über die Büroklammer kannst du eine einzelne Übung oder ein Foto deines Ansatzes anhängen. Umschalt-Klick öffnet die Ordnerauswahl.
4. Nutze **ILM** für eine konkrete Frage, **Lernen** für eine geführte Lektion oder **Üben** für eigene Versuche. Mit **TWF** lässt du einen Zwischenschritt prüfen. Beispiel für eine Rückfrage «Warum darf ich hier durch die Geschwindigkeit teilen? Gib mir nur einen Hinweis.»

Neue Profile sind leer. Es gibt keine mitgelieferten Fächer, keinen Dokumentkatalog und keine Synchronisierung mit Garçon Studios. Auch PDFs aus dem [ETH-Archiv](https://garcon-studios.ch/labs/eth-loris-hliddal-zusammenfassungen/) lädst du selbst herunter und verknüpfst sie manuell.

## Daten und KI

- Chats, Lernstand, Einstellungen und verknüpfte Pfade liegen unter `~/Library/Application Support/Hliddal Lernprogramm/` auf dem Mac oder `%APPDATA%\Hliddal Lernprogramm\` unter Windows. Originale müssen am verknüpften Ort verfügbar bleiben. Im Profil können Kopien, extrahierte Inhalte und unverschlüsselte Zugangsdaten liegen. Halte es und seine Backups privat.
- Externe Modelle erhalten den benötigten Kontext. Dazu können Dateipfade, Texte, Seitenbilder, frühere Nachrichten und Werkzeugergebnisse gehören. Auch Websuche, Diktat und zusätzliche Plugins können Daten an andere Dienste senden. Beschränke Dateizugriffe und verwende nur Unterlagen, die du mit den jeweiligen Diensten teilen darfst.
- Für den Update-Hinweis fragt die App beim Start und alle 24 Stunden bei GitHub nach der neusten Version. Dabei werden keine Inhalte aus deinem Profil übertragen.
- Kontrolliere Rechenwege und Fundstellen am Original. Der Wissensgraph verbindet behandelte Konzepte. Er belegt keine Prüfungsreife.

## Entwicklung

Mit Node 26 im Projektverzeichnis

```sh
npm ci
npm run plugins:setup
npm run dev
```

Der lokale Server läuft auf `http://localhost:3000`. Halte ihn auf dem eigenen Gerät. Der Desktop-Entwicklungsstart verwendet ein separates Profil.

[Technische Dokumentation](docs/README.md) · [Entwicklung und Tests](docs/development.md) · [Desktop-Builds und Releases](docs/desktop-release.md) · [Beiträge](CONTRIBUTING.md) · [Sicherheitsmeldungen](SECURITY.md)

## Herkunft und Lizenz

[AGPL-3.0-only](LICENSE). Der [Urheberhinweis](NOTICE.md) beschreibt die Änderungen an LearnHarness und den Bezug des zugehörigen Quellcodes. Der Quellstand einer veröffentlichten Version liegt beim gleichnamigen Git-Tag. Die Software wird im gesetzlich zulässigen Rahmen ohne Gewährleistung bereitgestellt.
