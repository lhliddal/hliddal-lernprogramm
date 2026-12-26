"use client";

import { createPortal } from "react-dom";
import { BookOpen, ChevronDown } from "lucide-react";
import { Hint } from "./ui/hint";
import { AnchoredPopover } from "./anchored-popover";
import { restoreWritingFocus } from "./writing-focus";
import { useState, useEffect, useRef, type ReactNode } from "react";
import { type HybridSettings, type SubjectChoice } from "@/src/core";

import { useSettingsDialog } from "./settings/settings-dialog";
import { SUBJECTS_CHANGED, NEW_SUBJECT } from "./subject-catalog-ui";

export type HybridControlsValue = HybridSettings;

export const HYBRID_DEFAULTS: HybridControlsValue = {
	selection: "auto", diagnosis: "active", checks: "adaptive",
};

export function useSubjects(subject?: string, isolated = false) {
	const [subjects, setSubjects] = useState<SubjectChoice[]>([]);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (isolated) return;
		const abort = new AbortController();
		let generation = 0;
		const refresh = async () => {
			const current = ++generation;
			try {
				const response = await fetch("/api/subjects", { signal: abort.signal, cache: "no-store" });
				if (!response.ok) throw Error();
				const data = await response.json();
				if (!Array.isArray(data) || data.some(s => !s || !Array.isArray(s.sources))) throw Error();
				if (abort.signal.aborted || current !== generation) return;
				setSubjects(data);
				setFailed(false);
			} catch { if (!abort.signal.aborted && current === generation) setFailed(true); }
		};
		void refresh();
		window.addEventListener("focus", refresh);
		window.addEventListener(SUBJECTS_CHANGED, refresh);
		return () => { abort.abort(); window.removeEventListener("focus", refresh); window.removeEventListener(SUBJECTS_CHANGED, refresh); };
	}, [isolated]);
	const current = subjects.find(s => s.id === subject);
	return { current, subjects, failed, subject };
}

function LearningMenu({ title, hint, label, children, closeOnChange }: { closeOnChange?: boolean; title: string; hint: string; label: string; children: ReactNode }) {
	const anchorRef = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	return <>
		<Hint label={open ? `${title} schliessen` : hint}>
			<button type="button" ref={anchorRef} aria-label={title + " · " + label} aria-expanded={open} aria-haspopup="dialog"
				className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-lg px-2 font-sans text-sm text-foreground/75 hover:bg-accent hover:text-foreground aria-expanded:bg-accent"
				onClick={() => { if (open) restoreWritingFocus(anchorRef.current); setOpen(!open); }}><span className="truncate">{label}</span><ChevronDown size={13} className={open ? "rotate-180" : ""}/></button>
		</Hint>
		{open && <AnchoredPopover anchorRef={anchorRef} preferredSide={closeOnChange ? "down" : "up"} followAnchor
			title={title} testid={title} onClose={reason => { if (reason === "escape") restoreWritingFocus(anchorRef.current); setOpen(false); return "closed"; }}
			className="w-72 max-w-[90vw] overflow-auto rounded-xl border bg-popover p-3 text-xs text-popover-foreground shadow-lg">
			<div className="grid gap-3 wrap-anywhere" onChange={closeOnChange ? () => {
				setOpen(false);
				restoreWritingFocus(anchorRef.current);
			} : undefined}>{children}</div>
		</AnchoredPopover>}
	</>;
}

export function SubjectPicker({ subjectHost, catalog, disabled, onChange, forImport = false }: {
	forImport?: boolean;
	subjectHost?: HTMLElement | null;
	catalog: ReturnType<typeof useSubjects>;
	disabled: boolean;
	onChange: (subject: string) => void;
}) {
	const { subjects, current, failed, subject } = catalog;
	const settings = useSettingsDialog();
	const select = (
		<div className="relative flex min-w-0 max-w-full items-center rounded-lg hover:bg-accent">
			<BookOpen size={15} className="pointer-events-none absolute left-2 text-muted-foreground"/>
			<select aria-label="Fach" className="h-8 min-w-0 max-w-full cursor-pointer appearance-none truncate rounded-lg bg-transparent pr-6 pl-7 font-sans text-sm font-medium [field-sizing:content] [&>option]:bg-background"
			disabled={disabled} value={subject ?? ""}
			title={current?.title ?? "Fach wählen"}
			onChange={e => {
				if (e.target.value === NEW_SUBJECT) return settings.open("subjects", NEW_SUBJECT);
				onChange(e.target.value);
				if (!forImport) restoreWritingFocus(e.currentTarget);
			}}>
			<option value="">{failed ? "Fächer nicht ladbar" : "Ohne Fach"}</option>
			{subject && !current && <option value={subject}>Fach nicht verfügbar</option>}
			{subjects.filter(s => forImport || !s.archived || s.id === subject).map(s => <option key={s.id} value={s.id}>{!forImport && s.sources.some(item => !item.available) ? "⚠ " : ""}{s.title}{s.semester && subjects.some(other => other.id !== s.id && other.title === s.title) && ` · ${s.semester}`}{s.archived && " (archiviert)"}</option>)}
			<option value={NEW_SUBJECT}>＋ Fach hinzufügen…</option>
		</select>
			<ChevronDown size={13} className="pointer-events-none absolute right-2 text-muted-foreground"/>
		</div>
	);
	return <>
		{subjectHost ? createPortal(select, subjectHost) : subjectHost === undefined && select}
		{!forImport && current && <LearningMenu title="Hilfsmittel" hint="Hilfsmittel anzeigen" label={`Hilfsmittel (${current.sources.length})`}>
			<strong>{current.title}</strong>
			<ul className="grid gap-1">
				{current.sources.map((s, index) => <li key={index}>
					{s.available && "✓ "}{s.label.replace(/ · zusätzlich zur eigenen ZSF abgegeben$/, "")}
					{!s.available && <span className="text-error"> · Nicht verfügbar</span>}
				</li>)}
			</ul>
			<button type="button" title="Fach direkt in den Einstellungen öffnen" className="border-t pt-2 text-left underline" onClick={() => settings.open("subjects", current.id)}>Fach und Hilfsmittel bearbeiten</button>
		</LearningMenu>}
	</>;
}

export function HybridControls({ subjectHost, modeHost, children, value, isolated = false, onChange, onIsolate, disabled = false }: {
	subjectHost?: HTMLElement | null;
	modeHost?: HTMLElement | null;
	children?: ReactNode;
	value: HybridControlsValue;
	isolated?: boolean;
	onChange: (value: HybridControlsValue) => void | Promise<void>;
	onIsolate: () => void;
	disabled?: boolean;
}) {
	const modeNames = { auto: "Automatisch", ilm: "ILM", teach: "Lernen", practice: "Üben" } as const;
	const catalog = useSubjects(value.subject, isolated);

	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);
	async function change(patch: Partial<HybridControlsValue>) {
		setSaving(true);
		setError("");
		try { await onChange({ ...value, ...patch }); }
		catch { setError("Einstellung konnte nicht gespeichert werden."); }
		finally { setSaving(false); }
	}
	const mode = (
		<div className="pointer-events-auto flex min-w-0 items-center text-xs">
			<LearningMenu closeOnChange title="Lernoptionen" hint="Lernmodus, Vorwissensdiagnose und Verständnisfragen einstellen. Nach «Auto» steht der aktive Modus." label={`${isolated ? "Isoliert · " : ""}${value.selection === "auto" ? "Auto" : modeNames[value.selection]}${value.active && value.active !== value.selection ? " · " + modeNames[value.active] : ""}`}>
				<label className="grid gap-1">Lernmodus
					<select title="Bei unklaren Aufträgen kann «Automatisch» das gewählte Modell fragen. Das kostet zusätzliche Tokens. ILM hilft direkt, «Lernen» führt durch Lektionen und «Üben» stellt Aufgaben." className="rounded border bg-background p-1.5" disabled={disabled || saving} value={value.selection}
						onChange={e => void change({ selection: e.target.value as HybridControlsValue["selection"] })}>
						{Object.entries(modeNames).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
					</select>
				</label>
				<label className="grid gap-1">Vorwissensdiagnose
					<select title="Aktiv fragt gezielt nach deinem Vorwissen. Situativ fragt nur bei Bedarf nach." className="rounded border bg-background p-1.5" disabled={disabled || saving} value={value.diagnosis}
						onChange={e => void change({ diagnosis: e.target.value as HybridControlsValue["diagnosis"] })}>
						<option value="active">Aktiv</option><option value="situational">Situativ</option>
					</select>
				</label>
				<label className="grid gap-1">Verständnisprüfungen
					<select title="Adaptiv prüft das Verständnis bei Bedarf. Aus deaktiviert zusätzliche Verständnisfragen." className="rounded border bg-background p-1.5" disabled={disabled || saving} value={value.checks}
						onChange={e => void change({ checks: e.target.value as HybridControlsValue["checks"] })}>
						<option value="adaptive">Adaptiv</option><option value="off">Aus</option>
					</select>
				</label>
				<button title={isolated ? "Dieser Chat nutzt weder Fachquellen noch den Wissensgraphen" : "Neuen Chat ohne Fachquellen und Wissensgraphen starten"} type="button" className="text-left underline" disabled={isolated || disabled || saving} onClick={onIsolate}>
					{isolated ? "Isolierte Sitzung" : "Neuen isolierten Chat öffnen"}
				</button>
			</LearningMenu>
		</div>
	);
	return (
		<div className="pointer-events-auto ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end text-xs">
			{!isolated && <div className="flex min-w-0 flex-wrap justify-end items-center gap-1"><SubjectPicker subjectHost={subjectHost} catalog={catalog} disabled={disabled || saving} onChange={subject => void change({ subject })} />{children}</div>}
			{modeHost ? createPortal(mode, modeHost) : modeHost === undefined && mode}
			{error && <p role="alert" className="text-destructive">{error}</p>}
		</div>
	);
}
