"use client";

import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Toggle } from "./controls";

const segmentLabels: Record<string, string> = {
	accuracy: "Genauigkeit", base: "Grundlagen", confidence: "Sicherheit", doctrine: "Grundsätze",
	formatting: "Formatierung", images: "Bilder", jobs: "Aufträge", "learner files": "Lerndateien",
	"learning evidence": "Lernnachweise", "mental model": "Denkmodell", method: "Methode",
	"motivated steps": "Schritte begründen", pdf: "PDF", planning: "Planung", predictions: "Vorhersagen",
	"probe doctrine": "Verständnis prüfen", "question principles": "Grundsätze für Fragen",
	"question tools": "Fragewerkzeuge", "saved session evidence": "Nachweise aus früheren Sitzungen",
	"side conversations": "Nebengespräche", style: "Stil", teaching: "Erklären", voice: "Tonfall",
	wegpruefung: "Wegprüfung", "system prompt": "Systemanweisung",
};

export function promptSegmentName(path: string): string {
	const name = (path.split("/").at(-1) ?? "").replace(/\.[^.]+$/, "").replace(/^[\d-]+/, "").replace(/-+/g, " ");
	return segmentLabels[name] ?? name.charAt(0).toUpperCase() + name.slice(1);
}

export function PromptSegmentRow({ path, usageHint, hasOverride, enabled, busy, switching, error, onView, onEdit, onToggle }: {
	path: string;
	usageHint?: string;
	hasOverride: boolean;
	enabled: boolean;
	busy: boolean;
	switching: boolean;
	error?: string;
	onView: (row: HTMLDivElement) => void;
	onEdit: (row: HTMLDivElement) => void;
	onToggle: (enabled: boolean) => void;
}) {
	const name = promptSegmentName(path);
	const row = useRef<HTMLDivElement>(null);
	return <div ref={row} role="group" aria-label={name} tabIndex={-1} data-testid={`prompt-segment-${path}`} className="border-t border-border/50 py-2 font-ui focus-visible:outline-1 focus-visible:outline-ring">
		<div data-testid={`prompt-row-${path}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
			<div className="min-w-0 flex-1 basis-44">
				<p className="font-prose text-(length:--lh-prose-size) text-foreground">{name}</p>
				{usageHint && <p className="mt-0.5 text-xs text-muted-foreground">{usageHint}</p>}
			</div>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<Button title="Originalanweisung lesen" type="button" size="xs" variant="ghost" disabled={busy} onClick={() => { if (row.current) onView(row.current); }}>Original anzeigen</Button>
				<Button title={hasOverride ? "Eigene Anweisung bearbeiten" : "Eigene Version dieser Anweisung erstellen"} type="button" size="xs" variant="outline" className={cn("min-w-[17ch]", switching && !busy && "disabled:opacity-100")} disabled={busy || switching} onClick={() => { if (row.current) onEdit(row.current); }}>
					{hasOverride ? "Eigene Version bearbeiten" : "+ Eigene Version"}
				</Button>
				<div className="flex items-center gap-2 sm:ml-2">
					<span className="w-[20ch] text-xs text-muted-foreground">Aktiv: <span className="text-foreground">{enabled ? "Deine Version" : "Standard"}</span></span>
					<span className={cn("flex", !hasOverride && "opacity-40")}>
						<Toggle label={`Deine Version für ${name} verwenden`} title="Eigene Version anstelle des Originals verwenden" checked={enabled} disabled={!hasOverride || busy || switching} onChange={onToggle} />
					</span>
				</div>
			</div>
		</div>
		{error && <p role="alert" className="mt-1 text-xs text-error">{error}</p>}
	</div>;
}
