"use client";

import type { CacheRetention } from "@earendil-works/pi-ai";

const OPTIONS = [
	{ value: undefined, compact: "Standard", label: "Pi-Standard", description: "Übernimmt die Einstellungen von Pi und der Umgebung." },
	{ value: "none", compact: "keiner", label: "Keinen Cache anfordern", description: "Pi fordert keinen Cache an. Anbieter können trotzdem automatisch zwischenspeichern." },
	{ value: "short", compact: "kurz", label: "Kurz speichern", description: "Die genaue Dauer hängt vom Anbieter und Modell ab." },
	{ value: "long", compact: "lang", label: "Lange speichern", description: "Längeres Speichern kann die Schreibkosten erhöhen." },
] as const;

export function cacheRetentionLabel(value: CacheRetention | undefined): string {
	return `Cache: ${OPTIONS.find((option) => option.value === value)!.compact}`;
}

export function CacheRetentionMenu({ value, onPick }: {
	value: CacheRetention | undefined;
	onPick: (value: CacheRetention | undefined) => void;
}) {
	return <>
		<div className="border-b border-border px-2 pb-2">
			<p className="text-card-foreground">Cache-Speicherdauer</p>
			<p className="mt-1 text-muted-foreground">Bestimmt die an Pi übermittelte Speicherdauer. Unterstützung und Dauer hängen vom Anbieter und Modell ab. Ein Cache-Treffer ist nicht garantiert.</p>
		</div>
		{OPTIONS.map((option) => <button title={option.description}
			key={option.value ?? "default"}
			type="button"
			data-testid={`cache-retention-option-${option.value ?? "default"}`}
			aria-pressed={value === option.value}
			onClick={() => onPick(option.value)}
			className={`rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted ${value === option.value ? "bg-muted/60" : ""}`}
		>
			<span className="flex justify-between gap-2 text-card-foreground"><span>{option.label}</span>{value === option.value && <span aria-hidden>✓</span>}</span>
			<span className="mt-1 block text-muted-foreground">{option.description}</span>
		</button>)}
	</>;
}
