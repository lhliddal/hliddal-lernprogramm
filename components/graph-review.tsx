"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrushCleaningIcon, Loader2Icon, Undo2Icon } from "lucide-react";
import { reviewLabel, type ChatSettings, type Cluster, type GraphNode, type ModelCatalogEntry, type ReviewLevel, type ReviewStatus, type ReviewSuggestion } from "@/src/core";
import { ToolContentResponse } from "./ai-elements/message";
import { HostCloseButton } from "./host-close-button";
import { HostDialog } from "./host-dialog";
import { SUBJECTS_CHANGED } from "./subject-catalog-ui";
import { GraphModelPicker } from "./graph-model-picker";
import { Button } from "./ui/button";
import { Hint } from "./ui/hint";

const levels = {
	quick: ["Zügig", "Auffällige Knoten und naheliegende Verbindungen"],
	normal: ["Normal", "Alle Themen, Zuordnungen und Zusammenhänge"],
	deep: ["Ausführlich", "Gesamtstruktur, fachübergreifende Bezüge und verfügbare Chatstellen · hoher Tokenverbrauch"],
} satisfies Record<ReviewLevel, string[]>;

type Action =
	| ({ action: "start"; level: ReviewLevel; messages?: string[]; id?: string } & ChatSettings)
	| { action: "apply"; id: string; indices: number[] }
	| { action: "cancel" | "dismiss" | "undo"; id: string };

export function GraphReviewControl({ nodes, clusters }: { nodes: GraphNode[]; clusters: Cluster[] }) {
	const [open, setOpen] = useState(false);
	const [chatMode, setChatMode] = useState(false);
	const [draft, setDraft] = useState("");
	const [history, setHistory] = useState<string[]>([]);
	const [level, setLevel] = useState<ReviewLevel>("normal");
	const [model, setModel] = useState<ModelCatalogEntry>();
	const [thinkingLevel, setThinkingLevel] = useState<ChatSettings["thinkingLevel"]>();
	const [status, setStatus] = useState<ReviewStatus>();
	const [selection, setSelection] = useState<number[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const request = useRef(0);
	const { job, last } = status ?? {};
	const running = job?.phase === "running";
	const chat = job ? !!job.chat : chatMode;
	const changes = job?.phase === "ready" && job.chat?.changes;
	const conversation = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = conversation.current;
		if (el) el.scrollTop = el.scrollHeight;
	}, [history, job?.phase, open]);

	// A GET in flight must never replace a newer cancellation or decision.
	const load = useCallback(async (action?: Action) => {
		const ticket = ++request.current;
		if (action) setBusy(true);
		setError("");
		try {
			const res = await fetch("/api/graph/review", action && {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
			});
			const data = await res.json();
			if (ticket !== request.current) return;
			if (!res.ok) {
				setError(data.error || "Die Anfrage ist fehlgeschlagen.");
				return;
			}
			const next: ReviewStatus = data;
			setStatus(next);
			if (next.job?.id !== job?.id || next.job?.phase !== job?.phase) {
				setSelection(next.job?.suggestions.flatMap((op, i) => op.clear ? [i] : []) ?? []);
			}
			const change = action?.action;
			if (next.job?.chat) setChatMode(true);
			if (action?.action === "start" && action.messages) {
				setDraft("");
				setHistory(prev => job?.chat ? [...prev, ...action.messages!.slice(-3, -1)] : prev);
			} else if (change === "start") {
				setModel(undefined);
				setThinkingLevel(undefined);
			}
			if (job?.chat && !next.job) {
				const outcome = change === "apply" ? "Auswahl übernommen." : change === "undo" ? "Graphänderungen rückgängig." :
					change === "cancel" ? "Abgebrochen." : job.chat.changes || job.suggestions.length ? "Offene Vorschläge verworfen." : "";
				setHistory(prev => [...prev, job.chat!.question, [job.chat!.answer, ...(job.applied?.map(a => a.label) ?? []),
					...(job.chat!.changes ?? []), outcome].filter(Boolean).join("\n").slice(0, 2400) || job.error || "Keine Änderung"]);
				if (change === "apply" && job.chat.changes) window.dispatchEvent(new Event(SUBJECTS_CHANGED));
			} else if (change === "apply" || change === "undo") {
				setOpen(false);
			}
			if (change === "apply" || change === "undo" || (next.job?.applied?.length && !job?.applied?.length)) {
				window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { review: true } }));
			}
			const grouped = action?.action === "apply" && action.indices.some(i => job?.suggestions[i]?.kind === "group");
			setNotice(grouped ? "Themen übernommen. Zum Erkunden hineinzoomen." :
				change === "apply" ? "Auswahl übernommen." : change === "undo" ? "Durchlauf rückgängig gemacht." : "");
		} catch {
			if (ticket === request.current) setError("Der Server ist nicht erreichbar. Lade den Stand erneut.");
		} finally {
			if (action) setBusy(false);
		}
	}, [job]);

	useEffect(() => {
		if (!notice) return;
		const timer = setTimeout(() => setNotice(""), 3800);
		return () => clearTimeout(timer);
	}, [notice]);

	useEffect(() => {
		if (!running || busy || error) return;
		const timer = setTimeout(() => void load(), 1500);
		return () => clearTimeout(timer);
	}, [running, busy, error, load, status]);

	function send() {
		if (!draft.trim() || busy || running) return;
		const prior = job?.chat ? [...history, job.chat.question, [job.chat.answer, ...(job.chat.changes ?? []),
			...(job.applied ?? []).map(a => "Übernommen: " + a.label), job.error,
			job.chat.changes || job.suggestions.length ? "Offene Vorschläge ersetzt." : ""].filter(Boolean).join("\n").slice(0, 2400) || "Keine Änderung"] : history;
		void load({ action: "start", id: job?.id, level, messages: [...prior.slice(-8), draft.trim()],
			model: model && { provider: model.provider, id: model.id }, thinkingLevel });
	}
	const title = "Wissensgraph aufräumen";
	const applied = job?.applied?.length ?? 0;
	const hasPreview = job?.phase === "ready" && job.suggestions.length > 0;
	const byId = useMemo(() => new Map(hasPreview ? nodes.map(n => [n.id, n] as const) : []), [nodes, hasPreview]);
	const topics = useMemo(() => new Map(clusters.map(c => [c.id, c])), [clusters]);
	const membership = useMemo(() => {
		const map = new Map<string, Cluster>();
		if (hasPreview) for (const c of clusters) for (const id of c.members) map.set(id, c);
		return map;
	}, [clusters, hasPreview]);
	const missing = job?.suggestions.some(s => s.kind === "title" ? !topics.has(s.id) : idsFor(s).some(id => !byId.has(id)));
	return (
		<>
			<span className="sr-only" role="status">{notice}</span>
			<span className="mx-0.5 h-4 border-l" />
			<Hint label={notice || (running ? "Prüfung läuft" : hasPreview ? "Vorschläge prüfen" : title)} side="bottom">
				<button type="button" aria-label={title} aria-haspopup="dialog" data-testid="graph-review"
					className="relative flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent"
					onClick={() => { setOpen(true); void load(); }}>
					{running ? <Loader2Icon className="size-3.5 animate-spin" /> : <BrushCleaningIcon className="size-3.5" />}
					<span className="@max-[48rem]/graph:sr-only">{hasPreview || changes ? "Vorschläge" : job?.chat ? "Graph-Chat" : applied ? "Änderungen" : "Aufräumen"}</span>
					{(hasPreview || applied > 0) && <span className="absolute top-0 right-0 size-1.5 rounded-full bg-primary" />}
				</button>
			</Hint>
			{open && <HostDialog open aria-label={title} onClose={() => {
				if (busy) return "blocked";
				setOpen(false);
				return "closed";
			}} backdropProps={{ className: "lh-no-drag fixed inset-0 flex items-center justify-center bg-background/80 p-4" }}
				frame={<div className="flex max-h-full w-[34rem] max-w-full flex-col gap-4 rounded-xl border bg-card p-5 text-sm shadow-xl" />}>
				<header className="flex items-center justify-between gap-2">
					<h2 className="font-semibold">{title}</h2>
					<HostCloseButton disabled={busy} onClick={() => setOpen(false)} />
				</header>
				{error && <div role="alert" className="text-xs text-destructive">
					{error} <button type="button" className="underline" onClick={() => void load()}>Neu laden</button>
				</div>}
				{!status && !error && <p role="status">Laden…</p>}
				{status && !job && <div className="flex items-center gap-1">
					{["Aufräumen", "Graph-Chat"].map((label, i) => <Button key={label} size="sm"
						variant={chat === !!i ? "secondary" : "ghost"} aria-pressed={chat === !!i}
						onClick={() => setChatMode(!!i)}>{label}</Button>)}
					{chat && history.length > 0 && <Button className="ml-auto" size="xs" variant="ghost"
						onClick={() => { setHistory([]); setDraft(""); }}>Neuer Chat</Button>}
				</div>}
				{chat && <div ref={conversation} aria-live="polite" className="min-h-20 max-h-[34vh] space-y-3 overflow-y-auto whitespace-pre-wrap wrap-anywhere">
					{!history.length && !job && <p className="text-muted-foreground">Was soll ich im Graphen ändern? Du kannst auch frühere Fächer anlegen und Quellen zuordnen.</p>}
					{[...history, ...(job?.chat ? [job.chat.question, job.phase === "ready" ? job.chat.answer : undefined] : [])].map((line, i) =>
						line && <p key={i} className={i % 2 ? "pr-4" : "ml-auto w-fit max-w-[88%] rounded-xl bg-muted px-3 py-2"}>{line}</p>)}
					{changes && <div className="space-y-1 rounded-lg border p-3 text-xs">
						{changes.map((line, i) => <p key={i}>{line}</p>)}
						<p className="pt-1 text-muted-foreground">Fachänderungen gelten appweit. Rückgängig wirkt nur auf den Graphen, einschliesslich der Zuordnungen.</p>
					</div>}
				</div>}
				{status && !job && <>
					<div className="min-h-0 space-y-3 overflow-y-auto">
						{!chat && <><p className="text-muted-foreground">Die KI ordnet Themen, vereinheitlicht Namen, führt Duplikate zusammen und prüft Verbindungen. Eindeutige Änderungen übernimmt sie direkt, bei Unsicherheit entscheidest du. Du kannst den Durchlauf rückgängig machen.</p>
						<fieldset disabled={busy} className="space-y-1 disabled:opacity-50">
							<legend className="sr-only">Prüftiefe</legend>
							{(Object.keys(levels) as ReviewLevel[]).map(key => (
								<label key={key} className="flex cursor-pointer items-start gap-3 rounded-lg border border-transparent p-2.5 hover:bg-accent has-checked:border-primary/40 has-checked:bg-primary/5">
									<input type="radio" name="review-level" value={key} checked={level === key} onChange={() => setLevel(key)} className="mt-1 accent-primary" />
									<span>{levels[key][0]}<span className="block text-xs text-muted-foreground">{levels[key][1]}</span></span>
								</label>
							))}
						</fieldset></>}
						{chat && <label className="flex items-center justify-between text-xs">Prüftiefe
							<select value={level} onChange={e => setLevel(e.target.value as ReviewLevel)} className="rounded border bg-card px-2 py-1">
								{Object.entries(levels).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
							</select></label>}
						<GraphModelPicker task="review" model={model} onModelChange={setModel} disabled={busy}
							thinkingLevel={thinkingLevel} onThinkingChange={setThinkingLevel} />
						{last && <div className="flex flex-wrap items-center justify-between gap-1 border-t pt-3 text-xs">
							<span className="text-muted-foreground">Zuletzt übernommen · {new Date(last.createdAt).toLocaleDateString("de-CH")} · {last.count} {last.count === 1 ? "Änderung" : "Änderungen"}</span>
							<Button size="sm" variant="ghost" disabled={busy} onClick={() => void load({ action: "undo", id: last.id })}>
								<Undo2Icon /> Rückgängig
							</Button>
						</div>}
					</div>
					{!chat && <footer className="flex justify-end">
						<Button size="sm" disabled={busy} onClick={() => void load({
							action: "start", level, model: model && { provider: model.provider, id: model.id }, thinkingLevel,
						})}>Prüfung starten</Button>
					</footer>}
				</>}
				{job && <>
					<div role="status" className="text-xs text-muted-foreground">
						{levels[job.level][0]}{job.total > 0 && ` · ${job.done} von ${job.total} Abschnitten geprüft`}
						{job.tokens > 0 && ` · ${job.tokens.toLocaleString("de-CH")} Tokens`}
					</div>
					{running && <div className="space-y-2">
						<progress aria-label="Prüffortschritt" value={job.total ? job.done : undefined} max={job.total || 1} className="h-1 w-full accent-primary" />
						<p>Du kannst das Fenster schliessen. Die Prüfung läuft weiter.</p>
					</div>}
					{job.phase === "failed" && <p role="alert">{job.error || "Prüfung fehlgeschlagen."}</p>}
					{applied > 0 && <details open={!hasPreview} className="min-h-12 overflow-y-auto border-y py-2 text-xs">
						<summary className="cursor-pointer font-medium">{applied} automatisch übernommen</summary>
						{job.applied?.map(({ label, reason }, index) => <div key={index} className="mt-2 wrap-anywhere">
							{label}<p className="text-muted-foreground">{reason}</p>
						</div>)}
					</details>}
					{job.phase === "ready" && !job.chat && !hasPreview && !applied && <p>Keine Änderungen vorgeschlagen.</p>}
					{hasPreview && (missing ? <p role="alert">Der Graph hat sich geändert. Verwirf die Vorschläge und prüfe erneut.</p> : <>
						<p className="text-xs font-medium">Deine Entscheidung</p>
						{job.suggestions.some(s => s.kind === "group") ?
							<p className="text-xs text-muted-foreground">Der Graph ordnet eindeutig verknüpfte Knoten automatisch den bestätigten Themen zu. Deine Quellen bleiben erhalten.</p>
							: job.suggestions.some(s => s.kind === "title") && <p className="text-xs text-muted-foreground">Titel von Quellengruppen helfen bei der Suche. Chat- und Dateinamen bleiben erhalten.</p>}
						{job.suggestions.some(s => s.kind === "derive") && <p className="text-xs text-muted-foreground">Neue Herleitungen erscheinen im Graphen als gestrichelte Pfeile.</p>}
						<div className="flex items-center justify-between text-xs">
							<span>{selection.length} von {job.suggestions.length} ausgewählt</span>
							<Button size="xs" variant="ghost" disabled={busy} onClick={() => setSelection(selection.length ? [] : job.suggestions.map((_, i) => i))}>
								{selection.length ? "Auswahl aufheben" : "Alle auswählen"}
							</Button>
						</div>
						<div className="min-h-0 divide-y overflow-y-auto border-y">
							{job.suggestions.map((s, index) => (
								<ReviewItem key={index} suggestion={s} nodes={byId} membership={membership} cluster={s.kind === "title" ? topics.get(s.id) : undefined}
									checked={selection.includes(index)} disabled={busy}
									onToggle={checked => setSelection(prev => checked ? [...prev, index] : prev.filter(i => i !== index))} />
							))}
						</div>
					</>)}
					<footer className="flex flex-wrap justify-end gap-2">
						{applied > 0 && last?.id === job.id && <Button size="sm" variant="ghost" disabled={busy}
							onClick={() => void load({ action: "undo", id: job.id })}><Undo2Icon /> Durchlauf rückgängig</Button>}
						<Button size="sm" variant="ghost" disabled={busy} onClick={() => void load({ action: running ? "cancel" : "dismiss", id: job.id })}>
							{running ? "Prüfung abbrechen" : hasPreview || changes ? "Offene verwerfen" : job.chat ? "Fertig" : applied ? "Fertig" : "Zurück"}
						</Button>
						{(hasPreview || changes) && !missing && <Button size="sm" disabled={busy || (!changes && !selection.length)}
							onClick={() => void load({ action: "apply", id: job.id, indices: selection })}>{changes ? "Fächer & Auswahl übernehmen" : "Auswahl übernehmen"}</Button>}
					</footer>
				</>}
				{chat && !running && <div className="space-y-2 border-t pt-3">
					<p className="text-xs text-muted-foreground">{changes || hasPreview ? "Eine neue Nachricht ersetzt offene Vorschläge." : "Eindeutige Graphänderungen gelten sofort. Fachänderungen bestätigst du."}</p>
					<div className="flex items-end gap-2">
						<textarea rows={2} maxLength={2400} aria-label="Nachricht an den Graph-Chat"
							className="min-w-0 flex-1 resize-none rounded-lg border bg-background px-3 py-2"
							placeholder="Ordne analysis2 dem früheren Fach Analysis II zu …"
							value={draft} onChange={e => setDraft(e.target.value)}
							onKeyDown={e => {
								if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
							}} />
						<Button size="sm" disabled={busy || !draft.trim()} onClick={send}>Senden</Button>
					</div>
				</div>}
			</HostDialog>}
		</>
	);
}

function idsFor(s: Exclude<ReviewSuggestion, { kind: "title" }>) {
	if ("members" in s) return s.members;
	if ("relation" in s) return [s.from, s.to];
	if (s.kind === "rename") return [s.id];
	return s.kind === "merge" ? [s.from, s.into] : [...s.premises, s.conclusion];
}

function ReviewItem({ suggestion: s, nodes, membership, cluster, checked, disabled, onToggle }: {
	membership: Map<string, Cluster>;
	suggestion: ReviewSuggestion; nodes: Map<string, GraphNode>; cluster?: Cluster; checked: boolean; disabled: boolean; onToggle: (checked: boolean) => void;
}) {
	const name = (id: string) => nodes.get(id)?.name;
	const [expanded, setExpanded] = useState(false);
	const label = reviewLabel(s, id => s.kind === "title" ? cluster?.label ?? "Ohne Titel" : name(id) ?? id);
	const subject = s.kind === "group" && membership.get(s.members[0]!)?.subjectTitle;
	return (
		<div className="space-y-1 py-3 pr-2 wrap-anywhere">
			<label className="flex cursor-pointer items-start gap-2">
				<input type="checkbox" checked={checked} disabled={disabled} onChange={e => onToggle(e.target.checked)} className="mt-1 accent-primary" />
				<span className="font-medium">{subject && <span className="font-normal text-muted-foreground">{subject} › </span>}{label}</span>
			</label>
			<p className="ml-5 text-xs text-muted-foreground">{s.reason}</p>
			<details className="ml-5 text-xs" onToggle={event => setExpanded(event.currentTarget.open)}>
				<summary className="cursor-pointer">{"members" in s ? "Knoten ansehen" : s.kind === "title" ? "Zugehörige Knoten" : s.kind === "rename" ? "Aussage anzeigen" : "Aussagen vergleichen"}</summary>
				{expanded && ("members" in s ? <ul className="mt-2 space-y-1">
					{s.members.map(id => {
						const previous = membership.get(id);
						return <li key={id}>{name(id)}{previous?.topic && previous.label && <span className="text-muted-foreground"> · bisher {[previous.parent, previous.label].filter(Boolean).join(" › ")}</span>}</li>;
					})}
				</ul> : s.kind === "title" ? <p className="mt-2 text-muted-foreground">
					{cluster?.subjectTitle && <strong>{cluster.subjectTitle} · </strong>}
					{cluster?.members.map(name).filter(Boolean).join(", ")}
				</p> : idsFor(s).map(id => <div key={id} className="mt-2">
					<div className="font-medium">{name(id)}{s.kind === "merge" && s.into === id && " · bleibt sichtbar"}</div>
					<ToolContentResponse mode="static" skipHtml controls={false} components={{ a: "span", img: () => null }}
						className="overflow-x-auto text-muted-foreground [--font-prose:var(--font-ui)] [--lh-prose-size:var(--text-xs)]">
						{nodes.get(id)?.statement}
					</ToolContentResponse>
				</div>))}
			</details>
		</div>
	);
}
