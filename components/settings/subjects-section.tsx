"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { documentType, type Subject, type SubjectSource, type SubjectCatalog as Catalog } from "@/src/core";
import { documentLabels, examLabels, NEW_SUBJECT, SUBJECTS_CHANGED } from "../subject-catalog-ui";

type SourceRow = { key: string; value: SubjectSource; original?: SubjectSource };
type SubjectDraft = { title: string; semester: string; instructions: string; sources: SourceRow[]; };
// Edits survive navigating away in this window. A reopened draft retains its
// original subject baseline so it cannot overwrite another window's changes.
const drafts = new Map<string, { baseline: string; draft: SubjectDraft }>();

const field = "min-w-0 w-full rounded-md border bg-background px-2.5 py-1.5 font-sans text-sm text-foreground";
const action = "inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium hover:bg-accent disabled:opacity-50";
const subtle = "rounded px-1 py-1 text-sm text-muted-foreground hover:text-foreground hover:underline";
const sectionTitle = "font-sans text-base font-semibold";
const newId = () => crypto.randomUUID();
const endpoint = "/api/subjects/catalog";

function Field({ name, children }: { name: string; children: ReactNode }) {
	return <label className="grid min-w-0 gap-1 text-sm text-muted-foreground">{name}{children}</label>;
}

function PathPicker({ add, onPick }: { add?: boolean; onPick: (path: string) => void }) {
	const input = useRef<HTMLInputElement>(null);
	const [error, setError] = useState("");
	const picker = typeof window === "undefined" ? undefined : window.lh?.getPathForFile;
	if (!picker && !add) return null;
	return <>
		<button type="button" className={action} onClick={() => picker ? input.current?.click() : onPick("")}>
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
			<label className="grid min-w-0 flex-1 gap-1 text-sm text-muted-foreground">Dateipfad
				<input className={field} value={path} placeholder="~/Studium/Datei.pdf" onChange={e => onChange(e.target.value)} />
			</label>
			<PathPicker onPick={picked => onChange(picked, true)}/>
		</div>
		{path && available === false && <p className="mt-1 text-sm text-error">Pfad nicht erreichbar. Prüfe den Speicherort und die Dateifreigabe.</p>}
	</div>;
}

function SourceEditor({ row, availability, change, remove }: {
	row: SourceRow; availability: Catalog["availability"]; change: (patch: Partial<SubjectSource>) => void; remove: () => void;
}) {
	const source = row.value;
	const [open, setOpen] = useState(!row.original);
	return <div data-source="" className="min-w-0 rounded-lg border bg-background/40">
		<button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent">
			<ChevronRight size={14} className={open ? "shrink-0 rotate-90" : "shrink-0"}/>
			<span className="min-w-0">
				<span className="block truncate font-sans text-sm">{source.label || "Neues Hilfsmittel"}</span>
				<span className="text-sm text-muted-foreground">{documentLabels[documentType(source)]} · {source.exam && source.exam !== "unknown" ? examLabels[source.exam] : "Prüfungszulassung offen"}{availability[source.path] === false && " · ⚠ Pfad prüfen"}</span>
			</span>
		</button>
		{open && <div className="grid gap-3 border-t px-3 py-3">
			<PathField path={source.path} available={availability[source.path]} onChange={(path, picked) => change({ path, ...(picked && !source.label && /\.[\w]+$/.test(path) ? { label: path.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "") } : {}) })}/>
			<Field name="Anzeigename"><input className={field} value={source.label} placeholder="z. B. Formelsammlung" onChange={e => change({ label: e.target.value })}/></Field>
			<div className="grid gap-3 @lg:grid-cols-[2fr_3fr]">
				<Field name="Dokumenttyp"><select className={field} value={documentType(source)} onChange={e => change({ kind: e.target.value === "tables" ? "tables" : "pdf" })}>
					{Object.entries(documentLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
				</select></Field>
				<Field name="Prüfungszulassung"><select className={field} value={source.exam ?? "unknown"} onChange={e => change({ exam: e.target.value as SubjectSource["exam"] })}>
					{Object.entries(examLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
				</select></Field>
			</div>
			<label className="flex items-start gap-2 font-sans text-sm">
				<input type="checkbox" className="mt-1" checked={source.editable === true} onChange={e => change({ editable: e.target.checked })}/>
				<span>Ich kann dieses Hilfsmittel selbst bearbeiten<small className="block text-muted-foreground">Wenn aktiviert, darf die KI auf Wunsch Änderungen vorschlagen.</small></span>
			</label>
			<button type="button" className={subtle + " justify-self-start"} onClick={remove}>Hilfsmittel aus Fach entfernen</button>
		</div>}
	</div>;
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
		if (sources.length > previous.current) form.current?.querySelector("[data-source]:last-child")?.scrollIntoView?.({ block: "center" });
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
		if (!title.trim()) { setError("Gib dem Fach einen Namen."); return; }
		if (sources.some(({ value }) => !value.label.trim() || !value.path.trim())) { setError("Für jedes Hilfsmittel werden Anzeigename und Dateipfad benötigt."); return; }
		if (sources.some(({ value }) => !/\.pdf$/i.test(value.path.trim()))) { setError("Wähle für jedes Hilfsmittel eine PDF-Datei."); return; }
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
	return <form ref={form} onSubmit={submit}><fieldset disabled={busy} className="grid min-w-0 gap-4">
		{stale && <p role="alert" className="text-sm text-error">Dieses Fach wurde seit deinem Entwurf geändert. Kopiere benötigte Änderungen und öffne das Fach nach dem Verwerfen erneut.</p>}
		<div className="grid gap-3 @sm:grid-cols-[2fr_1fr]">
			<Field name="Fachname"><input className={field} value={title} onChange={e => setTitle(e.target.value)} placeholder="z. B. Biochemie"/></Field>
			<Field name="Semester (optional)"><input className={field} value={semester} onChange={e => setSemester(e.target.value)} placeholder="z. B. Herbst 2026" list="known-subject-semesters"/></Field>
			<datalist id="known-subject-semesters">{[...new Set(catalog.subjects.map(s => s.semester).filter(Boolean))].map(s => <option key={s}>{s}</option>)}</datalist>
		</div>
		<section className="grid min-w-0 gap-2 border-t pt-3">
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
		<Field name="Persönliche Fachanweisungen (optional)"><textarea rows={2} className={field} value={instructions} placeholder="z. B. Verwende die Notation aus der Vorlesung." onChange={e => setInstructions(e.target.value)}/></Field>
		<div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t bg-card py-3">
			{error && <p role="alert" className="w-full text-sm text-error">{error}</p>}
			<button type="button" className={subtle} disabled={conflict} onClick={() => { drafts.delete(key); onCancel(); }}>{recovered ? "Entwurf verwerfen" : "Abbrechen"}</button>
			<button type="submit" disabled={stale || conflict} className="rounded-lg bg-foreground px-4 py-2 text-sm font-semibold text-background hover:opacity-90 disabled:opacity-50">{busy ? "Speichert…" : "Fach speichern"}</button>
		</div>
	</fieldset></form>;
}

export function SubjectsSection({ initialRow }: { initialRow?: string | null }) {
	const [catalog, setCatalog] = useState<Catalog | null>(null);
	const [editing, setEditing] = useState(initialRow ?? "");
	const header = useRef<HTMLElement>(null);
	useEffect(() => { header.current?.scrollIntoView?.({ block: "nearest" }); }, [editing]);
	const [reload, setReload] = useState(0);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [conflict, setConflict] = useState(false);
	const [notice, setNotice] = useState("");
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
		return <ul className="divide-y divide-border/60">{rows.map(row => {
			const missing = row.sources.some(s => catalog?.availability[s.path] === false);
			const archiveLabel = row.archived ? "Wiederherstellen" : "Archivieren";
			return <li key={row.id} className="group flex items-center gap-1">
				<button type="button" className="flex min-w-0 flex-1 flex-col items-start gap-x-4 @lg:flex-row @lg:items-center rounded-lg px-2 py-2.5 text-left hover:bg-accent focus-visible:bg-accent" disabled={busy} onClick={() => start(row.id)}>
					<span className="min-w-0 flex-auto wrap-anywhere text-base font-medium">{row.title}{drafts.has(row.id) && " · Entwurf"}</span>
					<span className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
						{missing && <span className="text-error">Pfad prüfen</span>}
						{row.archived && row.semester}
						{row.sources.length} Hilfsmittel
						<ChevronRight size={15}/>
					</span>
				</button>
				<button type="button" className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-accent focus-visible:bg-accent [@media(hover:none)]:opacity-100" disabled={busy || conflict}
					aria-label={row.title + (row.archived ? " wiederherstellen" : " archivieren")} title={archiveLabel}
					onClick={() => void save({ ...row, archived: !row.archived }, row.title + (row.archived ? " wiederhergestellt." : " archiviert."))}>
					{row.archived ? <ArchiveRestore size={16}/> : <Archive size={16}/>}
				</button>
			</li>;
		})}</ul>;
	}
	return <section data-testid="section-subjects" className="@container grid gap-4 px-6 pt-5 pb-3 font-sans [&_input:focus-visible]:ring-1 [&_select:focus-visible]:ring-1 [&_textarea:focus-visible]:ring-1 [&_button:focus-visible]:ring-1">
		<header ref={header} className="flex scroll-mt-5 flex-wrap items-center justify-between gap-2">
			{editing && <button type="button" disabled={busy || conflict} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground" onClick={() => start("")}><ChevronLeft size={15}/> Alle Fächer</button>}
			<h2 className="min-w-0 flex-1 wrap-anywhere text-xl font-semibold">{editing === NEW_SUBJECT ? "Fach hinzufügen" : subject?.title ?? "Fächer & Hilfsmittel"}</h2>
			{catalog && !editing && <button type="button" disabled={busy} className="inline-flex items-center gap-1.5 rounded-lg bg-foreground px-3 py-2 text-sm font-semibold text-background hover:opacity-90" onClick={() => start(NEW_SUBJECT)}><Plus size={15}/>{drafts.has(NEW_SUBJECT) ? "Neues Fach · Entwurf fortsetzen" : catalog.subjects.length ? "Fach hinzufügen" : "Erstes Fach hinzufügen"}</button>}
		</header>
		{error && <p role="alert" className="text-sm text-error">{error}</p>}
		{(conflict || (!catalog && error)) && <button type="button" className={action + " self-start"} onClick={() => {
			drafts.delete(editing); setEditing(""); setCatalog(null); setError(""); setConflict(false); setReload(v => v + 1);
		}}>{editing && conflict ? "Entwurf verwerfen und aktuellen Stand laden" : "Aktuellen Stand laden"}</button>}
		{notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
		{!catalog ? (!error && <p role="status" className="text-sm">Lädt…</p>) : editing === NEW_SUBJECT || subject
			? <SubjectForm key={editing} subject={subject} catalog={catalog} busy={busy} conflict={conflict} onSave={s => void save(s, `${s.title} gespeichert.`)} onCancel={() => start("")}/>
			: <>
				{!active.length && <p className="text-sm text-muted-foreground">Lege ein Fach an und verknüpfe deine Formelsammlungen, Skripte oder Übungsordner.</p>}
				{[...new Set(active.map(s => s.semester))].map(semester => <section key={semester} className="min-w-0">
					<h3 className="rounded-md bg-muted/60 px-2 py-1 font-ui text-xs font-medium text-foreground/80">{semester || "Ohne Semester"}</h3>
					{subjectList(active.filter(s => s.semester === semester))}
				</section>)}
				{archived.length > 0 && <details className="border-t pt-3"><summary className="cursor-pointer text-sm">Archivierte Fächer ({archived.length})</summary>{subjectList(archived)}</details>}
			</>}
	</section>;
}
