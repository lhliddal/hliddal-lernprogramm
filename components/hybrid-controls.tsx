"use client";

import { useState, useEffect } from "react";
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

export function SubjectPicker({ catalog, disabled, onChange }: {
	catalog: ReturnType<typeof useSubjects>;
	disabled: boolean;
	onChange: (subject: string) => void;
}) {
	const { subjects, current, failed, subject } = catalog;
	if (!subjects.length && !subject && !failed) return null;
	return (
		<select aria-label="Fach" className="lh-no-drag max-w-[30vw] truncate rounded-md border bg-background px-2 py-1 text-xs"
			disabled={disabled} value={subject ?? ""}
			title={current?.sources.map(s => (s.available ? "✓ " : "⚠ ") + s.label).join("\n") ?? "Fach wählen"}
			onChange={e => onChange(e.target.value)}>
			<option value="">{failed ? "Fächer nicht ladbar" : "Ohne Fach"}</option>
			{subject && !current && <option value={subject}>Fach nicht verfügbar</option>}
			{subjects.map(s => <option key={s.id} value={s.id}>{s.sources.some(item => !item.available) ? "⚠ " : ""}{s.title} · {s.semester}</option>)}
		</select>
	);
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
	const { current } = catalog;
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
		<div className="flex items-center gap-1 text-xs">
			{!isolated && <SubjectPicker catalog={catalog} disabled={disabled || saving} onChange={subject => void change({ subject })} />}
			<details open={error ? true : undefined} className="relative shrink-0 text-xs">
				<summary className="lh-no-drag cursor-pointer rounded-md px-2 py-1 text-muted-foreground hover:bg-accent" aria-label="Lernoptionen">
					{selectedLabel}{value.active && value.active !== value.selection && ` · ${value.active.toUpperCase()}`}
				</summary>
				<div className="absolute right-0 top-full z-50 mt-2 grid w-64 gap-3 rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg">
					{!isolated && current && <section className="grid gap-1">
						<strong>Quellen · {current.title}</strong>
						{current.sources.map(s => <span key={s.label}>{s.available ? "✓" : "Nicht verfügbar ·"} {s.label}</span>)}
					</section>}
					<label className="grid gap-1">Lernmodus
						<select className="rounded border bg-background p-1.5" disabled={disabled || saving} value={value.selection}
							onChange={e => void change({ selection: e.target.value as HybridControlsValue["selection"] })}>
							<option value="auto">Automatisch</option><option value="ilm">ILM</option>
							<option value="teach">Teach</option><option value="practice">Practice</option>
						</select>
					</label>
					<label className="grid gap-1">Vorwissensdiagnose
						<select className="rounded border bg-background p-1.5" disabled={disabled || saving} value={value.diagnosis}
							onChange={e => void change({ diagnosis: e.target.value as HybridControlsValue["diagnosis"] })}>
							<option value="active">Aktiv</option><option value="situational">Situativ</option>
						</select>
					</label>
					<label className="grid gap-1">Verständnisprüfungen
						<select className="rounded border bg-background p-1.5" disabled={disabled || saving} value={value.checks}
							onChange={e => void change({ checks: e.target.value as HybridControlsValue["checks"] })}>
							<option value="adaptive">Adaptiv</option><option value="off">Aus</option>
						</select>
					</label>
					<button type="button" className="text-left underline" disabled={isolated || disabled || saving} onClick={onIsolate}>
						{isolated ? "Isolierte Sitzung" : "Neuen isolierten Chat öffnen"}
					</button>
					{error && <p role="alert">{error}</p>}
				</div>
			</details>
		</div>
	);
}
