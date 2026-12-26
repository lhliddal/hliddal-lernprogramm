"use client";

import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { FilePlus2Icon, FolderPlusIcon, HistoryIcon, WaypointsIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { IMPORT_ACCEPT, type NotesImportProgress } from "@/lib/notes-import-limits.ts";
import { useGraphPanel } from "./graph-panel";
import type { ChatSettings, EmissionStats, ModelCatalogEntry, SubjectCatalog } from "@/src/core";
import { GraphModelPicker } from "./graph-model-picker";
import { SUBJECTS_CHANGED } from "./subject-catalog-ui";
import { useSubjects } from "./hybrid-controls";
import { Button } from "./ui/button";
import { createNotesImportQueue, EMPTY_IMPORT_QUEUE, inspectNotesFiles, notesPath } from "./notes-import-queue";

export { MAX_IMPORT_BYTES } from "@/lib/notes-import-limits.ts";
export { notesPath } from "./notes-import-queue";

// Transport-only types: never import the server's extraction/agent module here.
export interface NotesImportOptions extends ChatSettings {
	resume?: Pick<NotesImportProgress, "filePath" | "importedAt">;
	subject?: string;
	comment?: string;
}

export interface NotesImportResult {
	requestIndex: number;
	filePath: string;
	ok: boolean;
	outcome: "completed" | "failed" | "partial" | "aborted" | "busy";
	stats?: EmissionStats;
	error?: string;
	code?: string;
	missing?: string[];
	provider?: string;
	slots?: string[];
	notice?: string;
}

/** Contributor's strict attribution: validate the complete response before
 * applying any row, even when several files have identical basenames. */
export function parseNotesImportResults(body: unknown, files: readonly File[], resume?: NotesImportOptions["resume"]): NotesImportResult[] {
	const invalid = () => new Error("Ungültige Antwort beim Import. Prüfe vor einem neuen Versuch den Graphen.");
	if (!body || typeof body !== "object" || !("results" in body) || !Array.isArray(body.results) || body.results.length !== files.length) throw invalid();
	const seen = new Set<number>();
	for (const raw of body.results) {
		if (!raw || typeof raw !== "object") throw invalid();
		const r = raw as NotesImportResult;
		if (!Number.isInteger(r.requestIndex) || r.requestIndex < 0 || r.requestIndex >= files.length || seen.has(r.requestIndex) || r.filePath !== (resume?.filePath ?? notesPath(files[r.requestIndex]!))) throw invalid();
		seen.add(r.requestIndex);
		if (!["completed", "failed", "partial", "aborted", "busy"].includes(r.outcome) || typeof r.ok !== "boolean" || r.ok !== (r.outcome === "completed")) throw invalid();
		if (r.stats !== undefined) {
			if (!r.stats || typeof r.stats !== "object" || !Number.isFinite(r.stats.nodes) || r.stats.nodes < 0) throw invalid();
			for (const count of [r.stats.chains, r.stats.relations, r.stats.droppedChains]) {
				if (count !== undefined && (!Number.isFinite(count) || count < 0)) throw invalid();
			}
		}
		if (r.ok && !r.stats) throw invalid();
		if (!r.ok && typeof r.error !== "string") throw invalid();
		for (const field of ["error", "code", "provider", "notice"] as const) if (r[field] !== undefined && typeof r[field] !== "string") throw invalid();
		for (const field of ["missing", "slots"] as const) if (r[field] !== undefined && (!Array.isArray(r[field]) || !r[field]!.every((v) => typeof v === "string"))) throw invalid();
	}
	return body.results as NotesImportResult[];
}

export async function postNotesImport(files: readonly File[], options?: NotesImportOptions): Promise<NotesImportResult[]> {
	const form = new FormData();
	const { resume, ...settings } = options ?? {};
	if (options) form.set("options", JSON.stringify({ ...settings, continueAt: resume?.importedAt }));
	for (const file of files) {
		form.append("files", file);
		form.append("paths", resume?.filePath ?? notesPath(file));
	}
	const response = await fetch("/api/graph/import", { method: "POST", body: form });
	let body: unknown;
	try { body = await response.json(); }
	catch { throw new Error("Ungültige Antwort beim Import. Prüfe vor einem neuen Versuch den Graphen."); }
	if (!response.ok) {
		const detail = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? `: ${body.error}` : "";
		throw new Error(`Import fehlgeschlagen (HTTP ${response.status})${detail}${/[.!?]$/.test(detail) ? "" : "."} Prüfe vor einem neuen Versuch den Graphen.`);
	}
	return parseNotesImportResults(body, files, resume);
}

// Client module singleton: shared by both home views and successive selections.
// SSR never appends Files, and uses the immutable empty server snapshot.
const pageImportQueue = createNotesImportQueue(postNotesImport);
export function useNotesImport(callbacks: { onStart?: () => void; onFinish?: () => void } = {}) {
	const snapshot = useSyncExternalStore(pageImportQueue.subscribe, pageImportQueue.getSnapshot, () => EMPTY_IMPORT_QUEUE);
	const latest = useRef(callbacks);
	latest.current = callbacks;
	const seenCompletion = useRef(snapshot.completion);
	useEffect(() => {
		if (seenCompletion.current !== snapshot.completion) {
			seenCompletion.current = snapshot.completion;
			latest.current.onFinish?.();
		}
	}, [snapshot.completion]);
	return {
		errors: snapshot.errors, notices: snapshot.notices, importing: snapshot.importing,
		onImportFiles: (files: FileList | readonly File[] | null, options?: NotesImportOptions) => {
			if (!files || files.length === 0) return;
			latest.current.onStart?.();
			pageImportQueue.append(Array.from(files), options);
		},
	};
}

/** PR198's shared Files / Folder native picker. Unlike the donor, it remains
 * available while work is running; later selections join the SAME queue. */
export function NotesImportControl({ importing, onImportFiles }: { importing: boolean; onImportFiles: ReturnType<typeof useNotesImport>["onImportFiles"] }) {
	const filesRef = useRef<HTMLInputElement>(null);
	const folderRef = useRef<HTMLInputElement>(null);
	const panel = useGraphPanel("Neue Daten");
	const [selection, setSelection] = useState<{ files: File[]; resume?: NotesImportProgress }>();
	const [history, setHistory] = useState(false);
	const onChange = (event: ChangeEvent<HTMLInputElement>) => {
		if (event.target.files?.length) {
			panel.open();
			setSelection({ files: Array.from(event.target.files) });
		}
		event.target.value = "";
	};
	return (
		<div className="shrink-0 rounded-xl border bg-card/85 px-1 py-[3px] shadow-lg backdrop-blur">
			<input ref={filesRef} type="file" multiple accept={IMPORT_ACCEPT} className="hidden" onChange={onChange} />
			<input ref={folderRef} type="file" {...{ webkitdirectory: "" }} className="hidden" onChange={onChange} />
			<Hint label={importing ? "Auswertung läuft · Weitere Daten hinzufügen" : "Wissen aus Dateien in den Graphen übernehmen"} side="bottom">
				<button type="button" onClick={panel.open} aria-pressed={panel.active} data-testid="import-notes"
					className="flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground">
					<WaypointsIcon className={importing ? "size-3.5 motion-safe:animate-pulse" : "size-3.5"} />
					<span className="@max-[42rem]/graph:sr-only">Neue Daten</span>
				</button>
			</Hint>
			{panel.render(history ? <ImportHistory close={() => setHistory(false)} choose={(row, file) => {
				setHistory(false);
				setSelection({ files: [file], resume: row });
			}} /> : selection ? <ImportSelection files={selection.files} resume={selection.resume} close={() => setSelection(undefined)}
				start={options => { onImportFiles(selection.files, options); setSelection(undefined); }} /> :
				<div className="space-y-4 p-4">
					<h2 className="font-sans text-xl font-semibold">Wissen hinzufügen</h2>
					<p className="font-sans text-base text-foreground/75">Wähle Unterlagen für den Wissensgraphen. Du kannst sie vor der Auswertung einem Fach zuordnen.</p>
					<div className="grid gap-2">
						<Button onClick={() => filesRef.current?.click()}><FilePlus2Icon />Dateien auswählen</Button>
						<Button variant="outline" onClick={() => folderRef.current?.click()}><FolderPlusIcon />Ordner auswählen</Button>
					</div>
					<p className="font-sans text-sm text-muted-foreground">Für eine Lektion kannst du Unterlagen direkt im Chat anhängen.</p>
					<div className="border-t pt-3">
						<Button size="sm" variant="ghost" onClick={() => setHistory(true)}><HistoryIcon />Importverlauf</Button>
						{importing && <p role="status" className="mt-2 text-xs">Auswertung läuft. Du kannst weitere Dateien hinzufügen.</p>}
					</div>
				</div>)}
		</div>
	);
}

function ImportHistory({ close, choose }: { close: () => void; choose: (row: NotesImportProgress, file: File) => void }) {
	const [rows, setRows] = useState<NotesImportProgress[]>();
	const [error, setError] = useState("");
	const { subjects } = useSubjects();
	useEffect(() => {
		const controller = new AbortController();
		async function read() {
			try {
				const response = await fetch("/api/graph/import", { cache: "no-store", signal: controller.signal });
				if (!response.ok) throw new Error();
				setRows(await response.json());
			} catch {
				if (!controller.signal.aborted) setError("Importverlauf konnte nicht geladen werden.");
			}
		}
		void read();
		return () => controller.abort();
	}, []);
	return <div className="flex min-h-0 flex-col gap-3 p-4">
		<header className="flex items-center justify-between"><h2 className="font-semibold">Importverlauf</h2><Button size="sm" variant="ghost" onClick={close}>Zurück</Button></header>
		<p className="text-xs text-muted-foreground">Letzter Stand je Quelle. Zum Fortsetzen wähle dieselbe Datei erneut aus.</p>
		{error && <p role="alert" className="text-destructive">{error}</p>}
		{!rows && !error && <p>Wird geladen…</p>}
		{rows?.length === 0 && <p>Noch keine Dateien im Graphen.</p>}
		<ul className="divide-y overflow-y-auto">{rows?.map(row => {
			const pending = row.total !== undefined && row.done < row.total;
			const status = row.running ? "Läuft" : row.total === undefined ? "Älterer Import" : pending ? "Unvollständig" : "Abgeschlossen";
			const subject = subjects.find(s => s.id === row.subject);
			return <li key={row.filePath} className="space-y-1 py-3">
				<p className="wrap-anywhere font-medium">{row.filePath}</p>
				<p className="text-xs text-muted-foreground">{[subject?.title, new Date(row.importedAt).toLocaleString("de-CH"), status,
					row.total !== undefined && `${row.done}/${row.total} Abschnitte`].filter(Boolean).join(" · ")}</p>
				{pending && !row.running && <label className="inline-block cursor-pointer rounded border px-2 py-1 text-xs hover:bg-accent focus-within:ring">
					Datei zum Fortsetzen wählen
					<input type="file" accept={IMPORT_ACCEPT} className="sr-only" onChange={event => {
						const file = event.target.files?.[0];
						event.target.value = "";
						if (!file) return;
						if (file.name !== row.filePath.split("/").at(-1)) {
							setError(`Wähle die Originaldatei „${row.filePath}“ aus.`);
							return;
						}
						choose(row, file);
					}} />
				</label>}
			</li>;
		})}</ul>
	</div>;
}

const subjectKey = (name: string) => name.trim().normalize().replace(/\s+/gu, " ").toLowerCase();

// Resolve again on confirmation in case another window just created this subject.
async function createImportSubject(title: string, archived: boolean) {
	const endpoint = "/api/subjects/catalog";
	const response = await fetch(endpoint, { cache: "no-store" });
	if (!response.ok) throw new Error("Fachliste nicht lesbar.");
	const { revision, subjects }: SubjectCatalog = await response.json();
	const existing = subjects.filter(s => subjectKey(s.title) === subjectKey(title));
	if (existing.length > 1) throw new Error("Mehrere Fächer haben diesen Namen. Wähle das passende Fach aus.");
	if (existing.length) return existing[0]!.id;
	const subject = { id: crypto.randomUUID(), title, semester: "", sources: [], archived };
	const saved = await fetch(endpoint, {
		method: "PUT", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ revision, subjects: [...subjects, subject] }),
	});
	if (!saved.ok) throw new Error((await saved.json()).error || "Fach konnte nicht gespeichert werden.");
	window.dispatchEvent(new window.Event(SUBJECTS_CHANGED));
	return subject.id;
}

function ImportSelection({ files, resume, close, start }: {
	resume?: NotesImportProgress;
	files: File[];
	close: () => void;
	start: (options: NotesImportOptions) => void;
}) {
	const listId = useId();
	const { accepted, errors } = useMemo(() => inspectNotesFiles(files), [files]);
	const { subjects, failed } = useSubjects();
	const [name, setName] = useState("");
	const [choice, setChoice] = useState<string>();
	const [archived, setArchived] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const title = name.trim();
	const matches = subjects.filter(s => subjectKey(s.title) === subjectKey(title));
	const selected = matches.length === 1 ? matches[0] : matches.find(s => s.id === choice);
	const creating = !!title && !matches.length;
	const [model, setModel] = useState<ModelCatalogEntry>();
	const [thinkingLevel, setThinkingLevel] = useState<ChatSettings["thinkingLevel"]>();
	const [comment, setComment] = useState("");

	async function confirm() {
		setBusy(true);
		try {
			const subject = creating ? await createImportSubject(title, archived) : selected?.id;
			start({ subject, resume: resume && { filePath: resume.filePath, importedAt: resume.importedAt }, comment: comment.trim() || undefined,
				model: model && { provider: model.provider, id: model.id }, thinkingLevel });
		} catch (err) {
			setBusy(false);
			setError(err instanceof Error ? err.message : "Fach konnte nicht gespeichert werden.");
		}
	}

	return <div className="flex min-h-0 flex-1 flex-col gap-4 p-4">
		<h2 className="font-sans text-xl font-semibold">Auswertung vorbereiten</h2>
		<fieldset disabled={busy} className="min-h-0 min-w-0 space-y-3 overflow-y-auto">
			<p className="wrap-anywhere text-muted-foreground">{files.length === 1 ? resume?.filePath ?? notesPath(files[0]!) :
				`${files.length} Dateien · ${files[0]!.webkitRelativePath?.split("/")[0] || files[0]!.name} …`}</p>
			{errors.length > 0 && <p className="text-xs">{accepted.length} ausgewählt · {errors.length} übersprungen</p>}
			<NotesImportErrors errors={errors} />
			{!accepted.length && !errors.length && <p>Der Ordner enthält keine sichtbaren Dateien.</p>}
			{resume ? <p>{resume.done} von {resume.total} Abschnitten sind gespeichert. Nur fehlende Abschnitte werden ausgewertet. Die Fachzuordnung bleibt erhalten.</p> : <>
			<label className="block font-medium">Fach (optional)
				<input list={listId} value={name} placeholder="Fach auswählen oder neuen Namen eingeben"
					className="mt-1.5 block w-full rounded-lg border bg-background px-2.5 py-2 font-normal placeholder:text-muted-foreground focus-visible:outline-ring"
					onInput={e => { setName(e.currentTarget.value); setChoice(undefined); setArchived(false); setError(""); }} />
			</label>
			<datalist id={listId}>
				{subjects.map(s => <option key={s.id} value={s.title}>{[s.semester, s.archived && "Archiviert"].filter(Boolean).join(" · ")}</option>)}
			</datalist>
			{failed && <p className="text-xs text-destructive">Fachliste konnte nicht geladen werden.</p>}
			{matches.length > 1 && <div className="space-y-1">
				{matches.map(s => <label key={s.id} className="flex items-center gap-2">
					<input type="radio" name={listId} checked={choice === s.id} onChange={() => setChoice(s.id)} />
					{s.title} · {s.semester || s.id}{s.archived && " (archiviert)"}
				</label>)}
			</div>}
			{creating && <label className="flex items-start gap-2">
				<input type="checkbox" className="mt-1 accent-primary" checked={archived} onChange={e => setArchived(e.target.checked)} />
				<span>Früheres Fach<span className="block text-xs text-muted-foreground">
					{archived ? "Wird direkt archiviert und bleibt im Graphen sichtbar." : "Ohne Häkchen wird das neue Fach als aktiv angelegt."}
				</span></span>
			</label>}
			{matches.length === 1 && <p className="text-xs text-muted-foreground">{selected?.archived ? "Archiviertes Fach" : "Bestehendes Fach"}</p>}
			</>}
			<GraphModelPicker task="import" model={model} onModelChange={setModel} disabled={busy}
				thinkingLevel={thinkingLevel} onThinkingChange={setThinkingLevel} />
			<label className="block border-t pt-3 font-medium">Zusatzhinweise (optional)
				<textarea value={comment} onChange={event => setComment(event.target.value)} rows={3}
					placeholder="Zum Beispiel, was deine Abkürzungen bedeuten."
					className="mt-2 block w-full resize-y rounded-lg border bg-background p-2.5 font-normal placeholder:text-muted-foreground focus-visible:outline-ring" />
			</label>
			<p className="text-xs text-muted-foreground">Modell und Hinweise gelten für die Extraktion und den Abgleich mit dem Graphen bei diesem Import.</p>
		</fieldset>
		{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
		<footer className="flex flex-wrap justify-end gap-2">
			<Button size="sm" variant="ghost" disabled={busy} onClick={close}>Abbrechen</Button>
			<Button size="sm" disabled={busy || !accepted.length || (matches.length > 1 && !selected)} onClick={confirm}>
				{busy ? "Wird vorbereitet…" : resume ? "Fortsetzen" : "Auswertung starten"}
			</Button>
		</footer>
	</div>;
}

export function NotesImportErrors({ errors }: { errors: readonly string[] }) {
	const messages = errors.map((error, i) => <p key={i} role="alert" className="max-w-full whitespace-pre-wrap wrap-anywhere text-xs text-error">{error}</p>);
	return errors.length > 3 ? <details className="max-h-44 overflow-y-auto text-xs text-error"><summary className="cursor-pointer">{errors.length} Dateien mit Problemen</summary>{messages}</details> : <>{messages}</>;
}
export function NotesImportNotices({ notices }: { notices: readonly string[] }) {
	const messages = notices.map((notice, i) => <p key={i} role="status" className="max-w-full whitespace-pre-wrap wrap-anywhere text-xs text-muted-foreground">{notice}</p>);
	return notices.length > 3 ? <details className="max-h-44 overflow-y-auto text-xs text-muted-foreground"><summary className="cursor-pointer">{notices.length} Hinweise</summary>{messages}</details> : <>{messages}</>;
}
