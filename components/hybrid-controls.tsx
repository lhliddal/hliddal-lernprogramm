"use client";

import { useState } from "react";
import type { HybridSettings } from "@/src/core";

export type HybridControlsValue = {
	ownership?: HybridSettings["ownership"];
	selection: "auto" | "ilm" | "teach" | "practice";
	diagnosis: "active" | "situational";
	checks: "adaptive" | "off";
	active?: "ilm" | "teach" | "practice";
};

export const HYBRID_DEFAULTS: HybridControlsValue = {
	selection: "auto", diagnosis: "active", checks: "adaptive",
};

export function HybridControls({ value, isolated = false, onChange, onIsolate, disabled = false }: {
	value: HybridControlsValue;
	isolated?: boolean;
	onChange: (value: HybridControlsValue) => void | Promise<void>;
	onIsolate: () => void;
	disabled?: boolean;
}) {
	const selectedLabel = value.selection === "auto" ? "Auto" : value.selection.toUpperCase();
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
		<details className="relative shrink-0 text-xs">
			<summary className="lh-no-drag cursor-pointer rounded-md px-2 py-1 text-muted-foreground hover:bg-accent" aria-label="Lernoptionen">
				{selectedLabel}{value.active && value.active !== value.selection && ` · ${value.active.toUpperCase()}`}
			</summary>
			<div className="absolute right-0 top-full z-50 mt-2 grid w-64 gap-3 rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg">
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
	);
}
