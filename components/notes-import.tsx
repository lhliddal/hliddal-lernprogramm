"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { WaypointsIcon } from "lucide-react";
import { Hint } from "@/components/ui/hint";
import { IMPORT_ACCEPT } from "@/lib/notes-import-limits.ts";
import { useInteractionLayer, useInteractionLayers } from "@/components/interaction-layers";
import type { ChatSettings, ModelCatalogEntry } from "@/src/core";
import { GraphModelPicker } from "./graph-model-picker";
import { SubjectPicker, useSubjects } from "./hybrid-controls";
import { Button } from "./ui/button";
import { HostCloseButton } from "./host-close-button";
import { HostDialog, INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { createNotesImportQueue, EMPTY_IMPORT_QUEUE, notesPath } from "./notes-import-queue";

export { MAX_IMPORT_BYTES } from "@/lib/notes-import-limits.ts";
export { notesPath } from "./notes-import-queue";

// Transport-only types: never import the server's extraction/agent module here.
export interface NotesImportOptions extends ChatSettings {
	subject?: string;
	comment?: string;
}

export interface NotesImportResult {
	requestIndex: number;
	filePath: string;
	ok: boolean;
	outcome: "completed" | "failed" | "partial" | "aborted" | "busy";
	stats?: { nodes: number; chains?: number; droppedChains?: number };
	error?: string;
	code?: string;
	missing?: string[];
	provider?: string;
	slots?: string[];
	notice?: string;
}

/** Contributor's strict attribution: validate the complete response before
 * applying any row, even when several files have identical basenames. */
export function parseNotesImportResults(body: unknown, files: readonly File[]): NotesImportResult[] {
	const invalid = () => new Error("Ungültige Antwort beim Import. Prüfe vor einem neuen Versuch den Graphen.");
	if (!body || typeof body !== "object" || !("results" in body) || !Array.isArray(body.results) || body.results.length !== files.length) throw invalid();
	const seen = new Set<number>();
	for (const raw of body.results) {
		if (!raw || typeof raw !== "object") throw invalid();
		const r = raw as NotesImportResult;
		if (!Number.isInteger(r.requestIndex) || r.requestIndex < 0 || r.requestIndex >= files.length || seen.has(r.requestIndex) || r.filePath !== notesPath(files[r.requestIndex]!)) throw invalid();
		seen.add(r.requestIndex);
		if (!["completed", "failed", "partial", "aborted", "busy"].includes(r.outcome) || typeof r.ok !== "boolean" || r.ok !== (r.outcome === "completed")) throw invalid();
		if (r.stats !== undefined && (!r.stats || typeof r.stats !== "object" || !Number.isFinite(r.stats.nodes) || r.stats.nodes < 0 || (r.stats.chains !== undefined && (!Number.isFinite(r.stats.chains) || r.stats.chains < 0)))) throw invalid();
		if (r.ok && !r.stats) throw invalid();
		if (!r.ok && typeof r.error !== "string") throw invalid();
		for (const field of ["error", "code", "provider", "notice"] as const) if (r[field] !== undefined && typeof r[field] !== "string") throw invalid();
		for (const field of ["missing", "slots"] as const) if (r[field] !== undefined && (!Array.isArray(r[field]) || !r[field]!.every((v) => typeof v === "string"))) throw invalid();
	}
	return body.results as NotesImportResult[];
}

export async function postNotesImport(files: readonly File[], options?: NotesImportOptions): Promise<NotesImportResult[]> {
	const form = new FormData();
	if (options) form.set("options", JSON.stringify(options));
	for (const file of files) {
		form.append("files", file);
		form.append("paths", notesPath(file));
	}
	const response = await fetch("/api/graph/import", { method: "POST", body: form });
	let body: unknown;
	try { body = await response.json(); }
	catch { throw new Error("Ungültige Antwort beim Import. Prüfe vor einem neuen Versuch den Graphen."); }
	if (!response.ok) {
		const detail = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? `: ${body.error}` : "";
		throw new Error(`Import fehlgeschlagen (HTTP ${response.status})${detail}${/[.!?]$/.test(detail) ? "" : "."} Prüfe vor einem neuen Versuch den Graphen.`);
	}
	return parseNotesImportResults(body, files);
}

// Client module singleton: shared by both home views and successive selections.
// SSR never appends Files, and uses the immutable empty server snapshot.
const pageImportQueue = createNotesImportQueue(postNotesImport);
export function useNotesImport(callbacks: { onStart?: () => void; onFinish?: () => void } = {}) {
	const snapshot = useSyncExternalStore(pageImportQueue.subscribe, pageImportQueue.getSnapshot, () => EMPTY_IMPORT_QUEUE);
	const latest = useRef(callbacks);
	latest.current = callbacks;
	const seenCompletion = useRef(snapshot.completion);
	useEffect(() => {
		if (seenCompletion.current !== snapshot.completion) {
			seenCompletion.current = snapshot.completion;
			latest.current.onFinish?.();
		}
	}, [snapshot.completion]);
	return {
		errors: snapshot.errors, notices: snapshot.notices, importing: snapshot.importing,
		onImportFiles: (files: FileList | readonly File[] | null, options?: NotesImportOptions) => {
			if (!files || files.length === 0) return;
			latest.current.onStart?.();
			pageImportQueue.append(Array.from(files), options);
		},
	};
}

/** PR198's shared Files / Folder native picker. Unlike the donor, it remains
 * available while work is running; later selections join the SAME queue. */
export function NotesImportControl({ importing, onImportFiles }: { importing: boolean; onImportFiles: ReturnType<typeof useNotesImport>["onImportFiles"] }) {
	const filesRef = useRef<HTMLInputElement>(null);
	const folderRef = useRef<HTMLInputElement>(null);
	const [open, setOpen] = useState(false);
	const [selection, setSelection] = useState<File[]>();
	const hintId = useId();
	const onChange = (event: ChangeEvent<HTMLInputElement>) => {
		if (event.target.files?.length) setSelection(Array.from(event.target.files));
		event.target.value = "";
	};
	const rootRef = useRef<HTMLDivElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const interactions = useInteractionLayers();
	const popupLayer = useInteractionLayer({ kind: "popup", enabled: open, rootRef: panelRef, anchorRef: rootRef,
		onClose: () => { setOpen(false); return "closed"; } });
	const choices = [["Dateien", filesRef], ["Ordner", folderRef]] as const;
	return (
		<div ref={rootRef} className="relative shrink-0 rounded-xl border bg-card/85 px-1 py-[3px] shadow-lg backdrop-blur"
			onBlur={(event) => { if (interactions.isElementEligible(panelRef.current) && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
			{selection && <ImportDialog files={selection} close={() => setSelection(undefined)}
				start={options => { onImportFiles(selection, options); setSelection(undefined); }} />}
			<input ref={filesRef} type="file" multiple accept={IMPORT_ACCEPT} className="hidden" onChange={onChange} />
			<input ref={folderRef} type="file" {...{ webkitdirectory: "" }} className="hidden" onChange={onChange} />
			<Hint label="Wissen aus Dateien in den Graphen übernehmen" side="bottom">
				<button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" data-testid="import-notes"
					className="flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent">
					<WaypointsIcon className="size-3" />
					<span className="@max-[42rem]/graph:sr-only">{importing ? "Wird ausgewertet…" : "Dateien auswerten…"}</span>
				</button>
			</Hint>
			{open && (
				<div ref={panelRef} role="menu" aria-label="Wissen aus Dateien in den Graphen übernehmen" aria-describedby={hintId} style={{ zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order }} className="absolute right-0 top-full mt-1 w-52 rounded-lg border bg-card p-1 shadow-lg">
					<div role="none"><p id={hintId} className="px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">Für eine Lektion kannst du Unterlagen direkt im Chat anhängen.</p></div>
					{choices.map(([label, input]) => <button title={`${label} für den Wissensgraphen auswählen`} key={label} type="button" role="menuitem" className="block w-full rounded px-2 py-1 text-left text-xs hover:bg-accent"
						onClick={() => { setOpen(false); input.current?.click(); }}>{label}</button>)}
				</div>
			)}
		</div>
	);
}

function ImportDialog({ files, close, start }: {
	files: File[];
	close: () => void;
	start: (options: NotesImportOptions) => void;
}) {
	const [subject, setSubject] = useState("");
	const catalog = useSubjects(subject);
	const [model, setModel] = useState<ModelCatalogEntry>();
	const [thinkingLevel, setThinkingLevel] = useState<ChatSettings["thinkingLevel"]>();
	const [comment, setComment] = useState("");

	return <HostDialog open aria-label="Dateien auswerten" onClose={close}
		backdropProps={{ className: "lh-no-drag fixed inset-0 flex items-center justify-center bg-background/80 p-4" }}
		frame={<div className="flex max-h-full w-[34rem] max-w-full flex-col gap-4 rounded-xl border bg-card p-5 text-sm shadow-xl" />}>
		<header className="flex items-center justify-between gap-2">
			<h2 className="font-semibold">Dateien auswerten</h2>
			<HostCloseButton onClick={close} />
		</header>
		<div className="min-h-0 space-y-3 overflow-y-auto">
			<p className="wrap-anywhere text-muted-foreground">{files.length === 1 ? notesPath(files[0]!) :
				`${files.length} Dateien · ${files[0]!.webkitRelativePath?.split("/")[0] || files[0]!.name} …`}</p>
			<div className="flex items-center justify-between gap-3">
				<span className="font-medium">Fach</span>
				<SubjectPicker forImport catalog={catalog} disabled={false} onChange={setSubject} />
			</div>
			<GraphModelPicker task="import" model={model} onModelChange={setModel} disabled={false}
				thinkingLevel={thinkingLevel} onThinkingChange={setThinkingLevel} />
			<label className="block border-t pt-3 font-medium">Zusatzhinweise (optional)
				<textarea value={comment} onChange={event => setComment(event.target.value)} rows={3}
					placeholder="Zum Beispiel, was deine Abkürzungen bedeuten."
					className="mt-2 block w-full resize-y rounded-lg border bg-background p-2.5 font-normal placeholder:text-muted-foreground focus-visible:outline-ring" />
			</label>
			<p className="text-xs text-muted-foreground">Modell und Hinweise gelten für die Extraktion und den Abgleich mit dem Graphen bei diesem Import.</p>
		</div>
		<footer className="flex justify-end gap-2">
			<Button size="sm" variant="ghost" onClick={close}>Abbrechen</Button>
			<Button size="sm" disabled={!!subject && !catalog.current} onClick={() => start({
				subject: subject || undefined, comment: comment.trim() || undefined,
				model: model && { provider: model.provider, id: model.id }, thinkingLevel,
			})}>Auswertung starten</Button>
		</footer>
	</HostDialog>;
}

export function NotesImportErrors({ errors }: { errors: readonly string[] }) {
	return <>{errors.map((error, i) => <p key={i} role="alert" className="max-w-full whitespace-pre-wrap break-words text-xs text-error">{error}</p>)}</>;
}
export function NotesImportNotices({ notices }: { notices: readonly string[] }) {
	return <>{notices.map((notice, i) => <p key={i} role="status" className="max-w-full whitespace-pre-wrap break-words text-xs text-muted-foreground">{notice}</p>)}</>;
}
