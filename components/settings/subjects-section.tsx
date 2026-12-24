"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, FileText, Table2, Plus } from "lucide-react";
import { documentType, type Subject, type SubjectSource, type SubjectCatalog as Catalog } from "@/src/core";
import { documentLabels, examLabels, NEW_SUBJECT, SUBJECTS_CHANGED } from "../subject-catalog-ui";

type SourceRow = { key: string; value: SubjectSource; original?: SubjectSource };
type SubjectDraft = { title: string; semester: string; instructions: string; sources: SourceRow[]; };
// Edits survive navigating away in this window. A reopened draft retains its
// original subject baseline so it cannot overwrite another window's changes.
const drafts = new Map<string, { baseline: string; draft: SubjectDraft }>();

const field = "min-w-0 w-full rounded-lg border border-border bg-background px-3 py-2 font-sans text-base font-normal text-foreground hover:border-muted-foreground";
const action = "inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium hover:bg-accent disabled:opacity-50";
const subtle = "rounded px-1 py-1 text-sm text-muted-foreground hover:text-foreground hover:underline";
const sectionTitle = "font-sans text-lg font-semibold";
const newId = () => crypto.randomUUID();
const endpoint = "/api/subjects/catalog";

function Field({ name, children }: { name: string; children: ReactNode }) {
	return <label className="grid min-w-0 gap-1.5 text-sm font-medium text-foreground/85">{name}{children}</label>;
}

function PathPicker({ add, onPick }: { add?: boolean; onPick: (path: string) => void }) {
	const input = useRef<HTMLInputElement>(null);
	const [error, setError] = useState("");
	const picker = typeof window === "undefined" ? undefined : window.lh?.getPathForFile;
	if (!picker && !add) return null;
	return <>
		<button type="button" title={add ? "Zusammenfassung oder Tabellenwerk als PDF verknüpfen" : "Eine andere PDF-Datei auswählen"} className={action} onClick={() => picker ? input.current?.click() : onPick("")}>
			{add && <Plus size={14}/>}
			{add ? "Hilfsmittel hinzufügen" : "Wählen…"}
		</button>
		{picker && <input type="file" hidden ref={input} accept=".pdf" onChange={event => {
			try {
				const file = event.target.files?.[0];
				if (file) {
					const selectedPath = picker(file);
					if (!selectedPath) throw Error();
					onPick(selectedPath);
				}
			} catch { if (add) onPick(""); else setError("Dateiauswahl fehlgeschlagen."); }
			event.target.value = "";
		}}/>}
		{error && <span role="alert" className="text-sm text-error">{error}</span>}
	</>;
}

function PathField({ path, available, onChange }: { path: string; available?: boolean; onChange: (path: string, picked?: boolean) => void }) {
	return <div className="min-w-0">
		<div className="flex items-end gap-2">
			<label className="grid min-w-0 flex-1 gap-1.5 text-sm font-medium text-foreground/85">Dateipfad
				<input className={field} name="path" value={path} placeholder="~/Studium/Datei.pdf" onChange={e => onChange(e.target.value)} />
			</label>
			<PathPicker onPick={picked => onChange(picked, true)}/>
		</div>
		{path && available === false && <p className="mt-1 text-sm text-warning">Pfad nicht erreichbar. Prüfe den Speicherort und die Dateifreigabe.</p>}
	</div>;
}

function SourceEditor({ row, availability, change, remove }: {
	row: SourceRow; availability: Catalog["availability"]; change: (patch: Partial<SubjectSource>) => void; remove: () => void;
}) {
	const source = row.value;
	const Icon = source.kind === "tables" ? Table2 : FileText;
	return <details data-source="" open={!row.original} className="group min-w-0 overflow-hidden rounded-xl border border-border/80">
		<summary title="Dateipfad, Bearbeitbarkeit und Prüfungszulassung anzeigen oder ändern" className="flex w-full cursor-pointer list-none items-center gap-3 px-4 py-3 text-left hover:bg-accent group-open:bg-accent/50 focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
			<Icon aria-hidden="true" size={19} className="shrink-0 text-foreground/70"/>
			<span className="min-w-0 flex-1 wrap-anywhere">
				<span className="block text-base font-semibold">{source.label || "Neues Hilfsmittel"}</span>
				<span className="block text-sm leading-snug text-muted-foreground">
					{documentLabels[documentType(source)]} · {source.editable ? "Bearbeitbar" : "Fix"} · {source.exam && source.exam !== "unknown" ? examLabels[source.exam] : "Prüfungszulassung offen"}
				</span>
				{availability[source.path] === false && <span className="block text-sm text-warning">Pfad prüfen</span>}
			</span>
			<ChevronRight size={17} className="shrink-0 group-open:rotate-90"/>
		</summary>
		<div className="grid gap-4 border-t border-border/60 p-4">
			<PathField path={source.path} available={availability[source.path]} onChange={(path, picked) => change({ path, ...(picked && !source.label && /\.[\w]+$/.test(path) ? { label: path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "") } : {}) })}/>
			<Field name="Anzeigename"><input className={field} name="label" value={source.label} placeholder="z. B. Formelsammlung" onChange={e => change({ label: e.target.value })}/></Field>
			<div className="grid gap-3 @lg:grid-cols-[2fr_3fr]">
				<Field name="Dokumenttyp"><select className={field} value={documentType(source)} onChange={e => change({ kind: e.target.value === "tables" ? "tables" : "pdf" })}>
					{Object.entries(documentLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
				</select></Field>
				<Field name="Prüfungszulassung"><select className={field} value={source.exam ?? "unknown"} onChange={e => change({ exam: e.target.value as SubjectSource["exam"] })}>
					{Object.entries(examLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
				</select></Field>
			</div>
			<label className="flex cursor-pointer items-start gap-2.5 font-sans text-base">
				<input type="checkbox" className="mt-1 size-4 shrink-0 accent-foreground" checked={source.editable === true} onChange={e => change({ editable: e.target.checked })}/>
				<span>Selbst bearbeitbar<small className="block text-sm text-muted-foreground">Nur dann schlägt die KI auf Wunsch Änderungen am Dokument vor.</small></span>
			</label>
			<button type="button" className={"danger-action justify-self-start rounded-md px-2 py-1.5 text-sm font-medium"} title="Verknüpfung entfernen · Die PDF-Datei bleibt erhalten" onClick={remove}>Hilfsmittel aus Fach entfernen</button>
		</div>
	</details>;
}

function SubjectForm({ subject, catalog, busy, conflict, onSave, onCancel }: {
	subject?: Subject; catalog: Catalog; busy: boolean; conflict: boolean; onSave: (subject: Subject) => void; onCancel: () => void;
}) {
	const key = subject?.id ?? NEW_SUBJECT;
	const [recovered] = useState(() => drafts.get(key));
	const baseline = JSON.stringify(subject ?? null);
	const stale = recovered !== undefined && recovered.baseline !== baseline;
	const [initial] = useState<SubjectDraft>(() => ({
		title: subject?.title ?? "", semester: subject?.semester ?? "", instructions: subject?.instructions ?? "",
		sources: subject?.sources.map(source => ({ key: newId(), value: source, original: source })) ?? [],
	}));
	const [title, setTitle] = useState(recovered?.draft.title ?? initial.title);
	const [semester, setSemester] = useState(recovered?.draft.semester ?? initial.semester);
	const [instructions, setInstructions] = useState(recovered?.draft.instructions ?? initial.instructions);
	const [sources, setSources] = useState(recovered?.draft.sources ?? initial.sources);
	const form = useRef<HTMLFormElement>(null);
	const previous = useRef(sources.length);
	useEffect(() => {
		if (sources.length > previous.current) {
			const added = form.current?.querySelector("[data-source]:last-child");
			added?.querySelector<HTMLInputElement>('input[name="path"]')?.focus({ preventScroll: true });
			added?.scrollIntoView?.({ block: "center" });
		}
		previous.current = sources.length;
	}, [sources.length]);
	const [error, setError] = useState("");
	useEffect(() => {
		const draft = { title, semester, instructions, sources };
		if (title !== initial.title || semester !== initial.semester || instructions !== initial.instructions ||
			JSON.stringify(sources.map(s => s.value)) !== JSON.stringify(initial.sources.map(s => s.value))) {
			drafts.set(key, { baseline: recovered?.baseline ?? baseline, draft });
		} else drafts.delete(key);
	}, [key, baseline, initial, recovered, title, semester, instructions, sources]);
	function submit(event: FormEvent) {
		event.preventDefault();
		if (stale || busy || conflict) return;
		function invalid(message: string, field: string, index?: number) {
			setError(message);
			const entry = index === undefined ? undefined : form.current?.querySelectorAll<HTMLDetailsElement>("[data-source]")[index];
			if (entry) entry.open = true;
			const input = (entry ?? form.current)?.querySelector<HTMLInputElement>(`input[name="${field}"]`);
			input?.focus({ preventScroll: true });
			input?.scrollIntoView?.({ block: "center" });
		}
		if (!title.trim()) return invalid("Gib dem Fach einen Namen.", "title");
		for (const [index, { value }] of sources.entries()) {
			if (!/\.pdf$/i.test(value.path.trim())) return invalid("Wähle eine PDF-Datei oder gib ihren Pfad ein.", "path", index);
			if (!value.label.trim()) return invalid("Gib dem Hilfsmittel einen Anzeigenamen.", "label", index);
		}
		setError("");
		onSave({ ...subject, id: subject?.id ?? newId(), title: title.trim(), semester: semester.trim(), instructions: instructions.trim(),
			sources: sources.map(({ value, original }) => {
				const path = value.path.trim();
				const sameTypstFile = original?.kind === "typst" && original.path === path;
				const kind = value.kind === "tables" ? "tables" : sameTypstFile ? "typst" : "pdf";
				return { ...value, label: value.label.trim(), path, kind };
			}),
		});
	}
	return <form ref={form} onSubmit={submit} onInput={() => setError("")}><fieldset disabled={busy} className="grid min-w-0 gap-5">
		{stale && <p role="alert" className="text-sm text-warning">Dieses Fach wurde seit deinem Entwurf geändert. Kopiere benötigte Änderungen und öffne das Fach nach dem Verwerfen erneut.</p>}
		<div className="grid min-w-0 gap-4 @sm:grid-cols-[2fr_1fr]">
			<Field name="Fachname"><input className={field} name="title" value={title} onChange={e => setTitle(e.target.value)} placeholder="z. B. Biochemie"/></Field>
			<Field name="Semester (optional)"><input className={field} value={semester} onChange={e => setSemester(e.target.value)} placeholder="z. B. Herbst 2026" list="known-subject-semesters"/></Field>
			<datalist id="known-subject-semesters">{[...new Set(catalog.subjects.map(s => s.semester).filter(Boolean))].map(s => <option key={s}>{s}</option>)}</datalist>
		</div>
		<section className="grid min-w-0 gap-2.5 border-t border-border/60 pt-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className={sectionTitle}>Hilfsmittel</h3>
				<PathPicker add onPick={path => setSources(rows => [...rows, { key: newId(), value: {
					label: path.split(/[\/]/).pop()!.replace(/\.[^.]+$/, ""), path, kind: "pdf",
				} }])}/>
			</div>
			{!sources.length && <p className="text-sm text-muted-foreground">Verknüpfe eine Zusammenfassung oder ein Tabellenwerk als PDF.</p>}
			{sources.map(row => <SourceEditor key={row.key} row={row} availability={catalog.availability}
				change={patch => setSources(rows => rows.map(r => r.key === row.key ? { ...r, value: { ...r.value, ...patch } } : r))}
				remove={() => setSources(rows => rows.filter(r => r.key !== row.key))}/>)}
		</section>
		<Field name="Persönliche Fachanweisungen (optional)"><textarea rows={3} className={field} value={instructions} placeholder="z. B. Verwende die Notation aus der Vorlesung." onChange={e => setInstructions(e.target.value)}/></Field>
		<div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-card py-4">
			{error && <p role="alert" className="w-full text-sm text-error">{error}</p>}
			<button type="button" title={recovered ? "Gespeicherten Entwurf verwerfen" : "Zurück zur Übersicht ohne Speichern"} className={recovered ? "danger-action rounded-md px-2 py-1 text-sm" : subtle} disabled={conflict} onClick={() => { drafts.delete(key); onCancel(); }}>{recovered ? "Entwurf verwerfen" : "Abbrechen"}</button>
			<button type="submit" title="Fach mit Hilfsmitteln und persönlichen Anweisungen speichern" disabled={stale || conflict} className="rounded-lg bg-foreground px-4 py-2 text-sm font-semibold text-background hover:opacity-90 disabled:opacity-50">{busy ? "Speichert…" : "Fach speichern"}</button>
		</div>
	</fieldset></form>;
}

export function SubjectsSection({ initialRow }: { initialRow?: string | null }) {
	const [catalog, setCatalog] = useState<Catalog | null>(null);
	const [editing, setEditing] = useState(initialRow ?? "");
	const [reload, setReload] = useState(0);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [conflict, setConflict] = useState(false);
	const [notice, setNotice] = useState("");
	const header = useRef<HTMLElement>(null);
	useEffect(() => { header.current?.scrollIntoView?.({ block: "nearest" }); }, [editing, error]);
	useEffect(() => {
		const abort = new AbortController();
		void (async () => {
			try {
				const response = await fetch(endpoint, { signal: abort.signal, cache: "no-store" });
				if (!response.ok) throw Error();
				const loaded: Catalog = await response.json();
				if (!abort.signal.aborted) { setCatalog(loaded); setError(""); setConflict(false); }
			} catch { if (!abort.signal.aborted) setError("Die Fachliste konnte nicht geladen werden."); }
		})();
		return () => abort.abort();
	}, [reload]);

	function start(id: string) { setEditing(id); setError(""); setNotice(""); setConflict(false); }
	async function save(subject: Subject, message: string) {
		if (!catalog || busy || conflict) return;
		setBusy(true);
		setError("");
		try {
			const rows = catalog.subjects.some(s => s.id === subject.id)
				? catalog.subjects.map(s => s.id === subject.id ? subject : s) : [...catalog.subjects, subject];
			const response = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subjects: rows, revision: catalog.revision }) });
			if (!response.ok) {
				if (response.status === 409) setConflict(true);
				const problem = await response.json().catch(() => null);
				throw Error(problem?.error || "Speichern fehlgeschlagen.");
			}
			const updated: Catalog = await response.json();
			drafts.delete(editing);
			setCatalog(updated);
			setEditing("");
			setNotice(message);
			window.dispatchEvent(new window.Event(SUBJECTS_CHANGED));
		} catch (reason) { setError(reason instanceof Error ? reason.message : "Speichern fehlgeschlagen."); }
		finally { setBusy(false); }
	}
	const subject = catalog?.subjects.find(row => row.id === editing);
	const archived = catalog?.subjects.filter(s => s.archived) ?? [];
	const active = catalog?.subjects.filter(s => !s.archived) ?? [];
	function subjectList(rows: Subject[]) {
		return <ul className="divide-y divide-border/50">{rows.map(row => {
			const missing = row.sources.some(s => catalog?.availability[s.path] === false);
			const tables = row.sources.filter(source => source.kind === "tables").length;
			const summaries = row.sources.length - tables;
			const description = [
				summaries && `${summaries} ${summaries === 1 ? "Zusammenfassung" : "Zusammenfassungen"}`,
				tables && `${tables} ${tables === 1 ? "Tabellenwerk" : "Tabellenwerke"}`,
			].filter(Boolean).join(" · ");
			const archiveLabel = row.archived ? "Wiederherstellen" : "Archivieren";
			return <li key={row.id} className="flex items-center gap-1">
				<button type="button" className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-2 py-3.5 text-left hover:bg-accent focus-visible:bg-accent" disabled={busy} title={`«${row.title}» und zugehörige Hilfsmittel bearbeiten`} onClick={() => start(row.id)}>
					<span className="flex min-w-0 flex-1 flex-col gap-x-3 @xl:flex-row @xl:items-center @xl:justify-between">
						<span className="wrap-anywhere text-base font-medium">{row.title}{drafts.has(row.id) && " · Entwurf"}</span>
						<span className="text-sm text-muted-foreground @xl:text-right">
							{missing && <span className="text-warning">Pfad prüfen · </span>}
							{row.archived && row.semester && row.semester + " · "}
							{description || "Keine Hilfsmittel"}
						</span>
					</span>
					<ChevronRight size={16} className="shrink-0 text-muted-foreground"/>
				</button>
				<button type="button" className="grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground" disabled={busy || conflict}
					aria-label={row.title + (row.archived ? " wiederherstellen" : " archivieren")} title={`${archiveLabel} · ${row.title}`}
					onClick={() => void save({ ...row, archived: !row.archived }, row.title + (row.archived ? " wiederhergestellt." : " archiviert."))}>
					{row.archived ? <ArchiveRestore size={16}/> : <Archive size={16}/>}
				</button>
			</li>;
		})}</ul>;
	}
	return <section data-testid="section-subjects" className="@container grid min-w-0 grid-cols-1 gap-4 px-5 pt-5 pb-2 font-sans md:px-8 md:pt-6">
		<header ref={header} className="flex scroll-mt-5 flex-wrap items-center justify-between gap-2">
			{editing ? <>
				<button type="button" disabled={busy || conflict} title="Zur Fachübersicht zurückkehren" className="-ml-1 flex items-center gap-1 text-sm text-foreground/75 hover:text-foreground" onClick={() => start("")}><ChevronLeft size={15}/> Alle Fächer</button>
				<h3 className="w-full wrap-anywhere text-xl font-semibold">{editing === NEW_SUBJECT ? "Fach hinzufügen" : subject?.title}</h3>
			</> : catalog && <>
				<h3 className={sectionTitle}>{active.length === 1 ? "1 aktives Fach" : `${active.length} aktive Fächer`}</h3>
				<button type="button" disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3.5 py-2 text-sm font-semibold text-background hover:opacity-90" title={drafts.has(NEW_SUBJECT) ? "Ungespeicherten Fachentwurf öffnen" : "Neues Fach mit eigenen Hilfsmitteln einrichten"} onClick={() => start(NEW_SUBJECT)}><Plus size={16}/>{drafts.has(NEW_SUBJECT) ? "Neues Fach · Entwurf fortsetzen" : catalog.subjects.length ? "Fach hinzufügen" : "Erstes Fach hinzufügen"}</button>
			</>}
		</header>
		{error && <p role="alert" className="text-sm text-error">{error}</p>}
		{(conflict || (!catalog && error)) && <button type="button" title={editing && conflict ? "Lokale Änderungen verwerfen und gespeichertes Fach öffnen" : "Fächer erneut laden"} className={action + (editing && conflict ? " danger-action justify-self-start" : " justify-self-start")} onClick={() => {
			drafts.delete(editing); setEditing(""); setCatalog(null); setError(""); setConflict(false); setReload(v => v + 1);
		}}>{editing && conflict ? "Entwurf verwerfen und aktuellen Stand laden" : "Aktuellen Stand laden"}</button>}
		{notice && <p role="status" className="text-sm font-medium text-success">{notice}</p>}
		{!catalog ? (!error && <p role="status" className="text-sm">Lädt…</p>) : editing === NEW_SUBJECT || subject
			? <SubjectForm key={editing} subject={subject} catalog={catalog} busy={busy} conflict={conflict} onSave={s => void save(s, `${s.title} gespeichert.`)} onCancel={() => start("")}/>
			: <>
				{!active.length && <p className="text-sm text-muted-foreground">Lege ein Fach an, um Zusammenfassungen, Tabellenwerke und persönliche Lernhinweise zu hinterlegen.</p>}
				{[...new Set(active.map(s => s.semester))].map(semester => <section key={semester} className="min-w-0">
					<h3 className="rounded-md bg-accent/70 px-2 py-1.5 text-sm font-semibold text-foreground/85">{semester || "Ohne Semester"}</h3>
					{subjectList(active.filter(s => s.semester === semester))}
				</section>)}
				{archived.length > 0 && <details className="border-t pt-3"><summary title="Archivierte Fächer ansehen und wiederherstellen" className="cursor-pointer text-sm">Archivierte Fächer ({archived.length})</summary>{subjectList(archived)}</details>}
			</>}
	</section>;
}
