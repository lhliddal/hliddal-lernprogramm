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
		<SettingsRow label="Quellenreferenzen" hint={formats[mode].hint}>
			<select className="shrink-0 rounded-md border bg-background px-2 py-1 text-sm" aria-label="Quellenreferenzen"
				value={mode} disabled={saving} onChange={event => void save("agent", { ...record.agent, referenceMode: event.target.value })}>
				{Object.entries(formats).map(([id, option]) => <option key={id} value={id}>{option.label}</option>)}
			</select>
		</SettingsRow>
		<SettingsRow label="Referenzen standardmässig einklappen" hint="Du kannst sie in der Antwort jederzeit öffnen.">
			<Toggle label="Referenzen standardmässig einklappen" checked={collapsed} disabled={saving}
				onChange={collapseReferences => void save("appearance", { ...record.appearance, collapseReferences })} />
		</SettingsRow>
		<p className="border-t pt-3 text-xs text-muted-foreground">
			Das Format gilt für neue Antworten. Der separate Nachweis unter der Antwort zeigt unabhängig davon, welche Dokumente die App gelesen hat.
		</p>
	</SettingsSection>;
}
