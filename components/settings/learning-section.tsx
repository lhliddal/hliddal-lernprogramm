"use client";

import { useState } from "react";
import { FACTORY_SETTINGS, type ReferenceMode, type UserSettings } from "@/src/core";
import { SettingsRow, SettingsSection, Toggle } from "./controls";

const formats: Record<ReferenceMode, { label: string; hint: string }> = {
	detailed: { label: "Ausführlich", hint: "Fundstellen mit Originalformeln, Definitionen und Voraussetzungen." },
	compact: { label: "Kompakt", hint: "Eine kurze Zeile pro Fundstelle mit Dokument, Seite und Abschnitt." },
	"on-request": { label: "Nur auf Nachfrage", hint: "Die KI prüft die Quellen weiterhin und zeigt Referenzen auf Anfrage." },
};

export function LearningSection({ record, write }: {
	record: UserSettings;
	write: (section: "agent" | "appearance", body: object) => Promise<boolean>;
}) {
	const mode = record.agent?.referenceMode ?? FACTORY_SETTINGS.agent.referenceMode;
	const collapsed = record.appearance?.collapseReferences ?? FACTORY_SETTINGS.appearance.collapseReferences;
	const [saving, setSaving] = useState(false);
	async function save(section: "agent" | "appearance", body: object) {
		setSaving(true);
		try { await write(section, body); }
		finally { setSaving(false); }
	}

	return <SettingsSection title="Lernen & ILM" testid="section-learning">
		<fieldset disabled={saving} className="min-w-0">
			<legend className="mb-3 text-lg font-semibold">Quellenangaben in neuen Antworten</legend>
			<div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/80">
				{Object.entries(formats).map(([id, option]) => (
					<label key={id} className="flex cursor-pointer items-start gap-3 p-4 hover:bg-accent/50 has-checked:bg-accent">
						<input type="radio" name="reference-mode" value={id} checked={mode === id}
							className="mt-1 size-4 shrink-0 accent-foreground"
							onChange={() => void save("agent", { ...record.agent, referenceMode: id })}/>
						<span><span className="block text-base font-semibold">{option.label}</span>
							<span className="block text-sm text-foreground/75">{option.hint}</span></span>
					</label>
				))}
			</div>
		</fieldset>
		<SettingsRow label="ZSF-Referenzen aufgeklappt anzeigen">
			<Toggle title={collapsed ? "Fundstellen in neuen Antworten direkt anzeigen" : "Fundstellen in neuen Antworten zunächst einklappen"} label="ZSF-Referenzen aufgeklappt anzeigen" checked={!collapsed} disabled={saving}
				onChange={open => void save("appearance", { ...record.appearance, collapseReferences: !open })} />
		</SettingsRow>
	</SettingsSection>;
}
