# Desktop-Releases

Jeder Push auf `main` startet einen [Release-Lauf](../.github/workflows/release.yml) für genau den gepushten Commit. Die Version entsteht aus der Basis in `package.json` und der Laufnummer dieses Workflows. Bei der Basis `0.9.3` erhält beispielsweise Lauf 12 die Version `0.9.15`. Fehlgeschlagene Läufe lassen Lücken. Ein erneuter Versuch im selben Lauf verwendet dieselbe Version. Bei einem neuen Major- oder Minor-Zweig die Paketbasis erhöhen.

## Prüfung und Veröffentlichung

1. Der [CI-Workflow](../.github/workflows/ci.yml) prüft Typen, Tests und Lint mit Node 26. Pull Requests durchlaufen zusätzlich die Standalone-Prüfung.
2. Parallel dazu bauen macOS und Windows aus getrennten frischen Checkouts. Beide setzen die berechnete Version vor dem Next-Build, prüfen die nativen Module und starten den gepackten Server mit Testdaten. Der Schritt `npm run desktop:prepare` sammelt die [Lizenzhinweise](licenses/SOURCES.md) für die mitgelieferten Komponenten. Die [Paketierung](../scripts/build-server.mjs) akzeptiert nur die benötigten obersten Verzeichnisse und prüft die Vollständigkeit des Servers.
3. Der Mac-Lauf signiert das Apple-Silicon-App-Bundle ad hoc, erstellt ein DMG, bindet es ein und verifiziert die enthaltene Signatur. Windows baut einen NSIS-Installer für x64 und installiert ihn temporär für den Runner-Benutzer. Auf beiden Systemen startet der [Pakettest](../scripts/smoke-packaged.mjs) den tatsächlich ausgelieferten Server mit einem leeren Profil und prüft Fachauswahl, eigene Unterlagen und ILM-Prompts.
4. Erst nach erfolgreicher CI und beiden Paketprüfungen startet die Veröffentlichung. Ein einzelner [Publikationsschritt](../scripts/desktop-release.py) lädt beide geprüften Installer in einen GitHub-Entwurf. Er vergleicht Dateinamen, Grösse und SHA-256 mit den hochgeladenen Assets. Danach veröffentlicht er den Entwurf mit dem Tag `v<Version>`, dem zugehörigen Quellstand und den Versionshinweisen. Nur dieser Job erhält Schreibrechte.
5. Scheitert ein Schritt, bleibt die bisherige Version unter `releases/latest` erreichbar. Der fehlgeschlagene Lauf kann wiederholt werden. Fertige Releases bleiben bestehen. Werden parallele Builds in anderer Reihenfolge fertig, verweist `latest` weiterhin auf die höchste erfolgreich publizierte Version.

Die stabilen Downloadpfade im Repository lauten `releases/latest/download/Hliddal-Lernprogramm-macOS-arm64.dmg` und `releases/latest/download/Hliddal-Lernprogramm-Windows-x64.exe`. Sie sind verfügbar, sobald der erste erfolgreiche Lauf veröffentlicht wurde. Bei einem privaten Repository benötigt der Download ein berechtigtes GitHub-Konto.

## Installation und Signatur

Das Mac-Paket ist ad hoc signiert und enthält keine Apple-Notarisierung. macOS kann beim ersten Öffnen eine Bestätigung in den Systemeinstellungen verlangen. Der Windows-Installer ist unsigniert. Windows kann den Herausgeber als unbekannt anzeigen. Der Workflow benötigt den automatisch bereitgestellten GitHub-Token. Die Rechner auf GitHub benötigen aktivierte Actions und Schreibzugriff auf Releases für den Publikationsjob.

Der Workflow setzt neben der Version die Markierung `hliddalRelease`. Nur damit [prüft die App](../electron/release-updates.cjs) beim Start und alle 24 Stunden, wohin `releases/latest` weiterleitet, und verlinkt bei einer neueren Version den Installer. Die Weiterleitung unterliegt nicht dem Stundenlimit der GitHub-API, das sich alle Geräte hinter derselben Adresse teilen. Weil jeder Push eine Version veröffentlicht, pausiert «Später» alle Hinweise für eine Woche. Lokale Builds behalten die Paketbasis und zeigen keine Hinweise.

Neue Versionen werden über die jeweilige Installationsdatei installiert. Das Profil mit den Fächern, verknüpften Unterlagen und Sitzungen bleibt separat.

## Lokal prüfen

Auf einem Mac mit Apple Silicon kannst du mit installierten Projektabhängigkeiten eine lokal signierte App bauen und mit einem isolierten Testprofil prüfen.

```sh
npm run desktop:dist
node scripts/smoke-packaged.mjs "dist-local/mac-arm64/Hliddal Lernprogramm.app"
```

Der native Windows-Lauf im Release-Workflow enthält dieselben Prüfungen für den fertigen Installer. Für einen lokalen Windows-Test denselben Ablauf auf einem x64-System mit Node 26 und installierten Projektabhängigkeiten ausführen.
