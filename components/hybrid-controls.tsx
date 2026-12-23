"use client";

import { Hint } from "./ui/hint";
import { AnchoredPopover } from "./anchored-popover";
import { useState, useEffect, useRef, type ReactNode } from "react";
import type { HybridSettings } from "@/src/core";

export type HybridControlsValue = HybridSettings;
type Subject = { id: string; title: string; semester: string; sources: { label: string; available: boolean }[] };

export const HYBRID_DEFAULTS: HybridControlsValue = {
	selection: "auto", diagnosis: "active", checks: "adaptive",
};

export function useSubjects(subject?: string, isolated = false) {
	const [subjects, setSubjects] = useState<Subject[]>([]);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		if (isolated) return;
		const abort = new AbortController();
		const refresh = async () => {
			try {
				const response = await fetch("/api/subjects", { signal: abort.signal, cache: "no-store" });
				if (!response.ok) throw Error();
				const data = await response.json();
				if (!Array.isArray(data) || data.some(s => !s || !Array.isArray(s.sources))) throw Error();
				setSubjects(data);
				setFailed(false);
			} catch { if (!abort.signal.aborted) setFailed(true); }
		};
		void refresh();
		window.addEventListener("focus", refresh);
		return () => { abort.abort(); window.removeEventListener("focus", refresh); };
	}, [isolated]);
	const current = subjects.find(s => s.id === subject);
	return { current, subjects, failed, subject };
}

function LearningMenu({ title, hint, label, children }: { title: string; hint: string; label: string; children: ReactNode }) {
	const anchorRef = useRef<HTMLButtonElement>(null);
	const [open, setOpen] = useState(false);
	return <>
		<Hint label={open ? `${title} schliessen` : hint}>
			<button type="button" ref={anchorRef} aria-expanded={open} aria-haspopup="dialog"
				className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
				onClick={() => setOpen(!open)}>{label} ▴</button>
		</Hint>
		{open && <AnchoredPopover anchorRef={anchorRef} preferredSide="up" followAnchor
			title={title} testid={title} onClose={() => { setOpen(false); return "closed"; }}
			className="w-72 max-w-[90vw] overflow-auto rounded-xl border bg-popover p-3 text-xs text-popover-foreground shadow-lg">
			<div className="grid gap-3">{children}</div>
		</AnchoredPopover>}
	</>;
}

export function SubjectPicker({ catalog, disabled, onChange }: {
	catalog: ReturnType<typeof useSubjects>;
	disabled: boolean;
	onChange: (subject: string) => void;
}) {
	const { subjects, current, failed, subject } = catalog;
	if (!subjects.length && !subject && !failed) return null;
	return <>
		<select aria-label="Fach" className="min-w-0 max-w-[42vw] cursor-pointer truncate rounded-md border bg-background px-2 py-1 text-xs"
			disabled={disabled} value={subject ?? ""}
			title={["Fach wählen, um die zugehörigen Zusammenfassungen zu nutzen. Ohne Fach geht es auch.", ...(current?.sources ?? []).map(s => (s.available ? "✓ " : "⚠ ") + s.label)].join("\n")}
			onChange={e => onChange(e.target.value)}>
			<option value="">{failed ? "Fächer nicht ladbar" : "Ohne Fach"}</option>
			{subject && !current && <option value={subject}>Fach nicht verfügbar</option>}
			{subjects.map(s => <option key={s.id} value={s.id}>{s.sources.some(item => !item.available) ? "⚠ " : ""}{s.title} · {s.semester}</option>)}
		</select>
		{current && <LearningMenu title="Quellen" hint="Zeigt, welche Zusammenfassungen für dieses Fach verfügbar sind." label={`Quellen (${current.sources.length})`}>
			<strong>{current.title}</strong>
			{current.sources.map(s => <span key={s.label}>{s.available ? "✓" : "Nicht verfügbar ·"} {s.label}</span>)}
		</LearningMenu>}
	</>;
}

export function HybridControls({ value, isolated = false, onChange, onIsolate, disabled = false }: {
	value: HybridControlsValue;
	isolated?: boolean;
	onChange: (value: HybridControlsValue) => void | Promise<void>;
	onIsolate: () => void;
	disabled?: boolean;
}) {
	const selectedLabel = value.selection === "auto" ? "Auto" : value.selection.toUpperCase();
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
	return (
		<div className="pointer-events-auto mb-2 flex flex-wrap items-center justify-end gap-1 text-xs">
			{!isolated && <SubjectPicker catalog={catalog} disabled={disabled || saving} onChange={subject => void change({ subject })} />}
			<LearningMenu title="Lernoptionen" hint="Lernmodus, Vorwissensdiagnose und Verständnisfragen einstellen. Der Pfeil zeigt den aktiven Modus." label={`${isolated ? "Isoliert · " : ""}Lernmodus · ${selectedLabel}${value.active && value.active !== value.selection ? " → " + value.active.toUpperCase() : ""}`}>
				<label className="grid gap-1">Lernmodus
					<select title="Auto kann bei unklaren Lernaufträgen kurz das gewählte Modell fragen. Das verbraucht zusätzliche Tokens. ILM hilft direkt, Teach gibt Lektionen und Practice stellt Aufgaben." className="rounded border bg-background p-1.5" disabled={disabled || saving} value={value.selection}
						onChange={e => void change({ selection: e.target.value as HybridControlsValue["selection"] })}>
						<option value="auto">Automatisch</option><option value="ilm">ILM</option>
						<option value="teach">Teach</option><option value="practice">Practice</option>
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
			{error && <p role="alert" className="text-destructive">{error}</p>}
		</div>
	);
}
