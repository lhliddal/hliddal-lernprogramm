"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpIcon, ArrowUpLeftIcon, BrushCleaningIcon, Loader2Icon, MessageSquareIcon, Undo2Icon } from "lucide-react";
import { reviewLabel, type ChatSettings, type Cluster, type GraphNode, type ModelCatalogEntry, type ReviewLevel, type ReviewStatus, type ReviewSuggestion } from "@/src/core";
import { ToolContentResponse } from "./ai-elements/message";
import { useGraphPanel } from "./graph-panel";
import { SUBJECTS_CHANGED } from "./subject-catalog-ui";
import { GraphModelPicker } from "./graph-model-picker";
import { Button } from "./ui/button";
import { Hint } from "./ui/hint";

const levels = {
	quick: ["Zügig", "Prüft auffällige, isolierte und mögliche doppelte Knoten."],
	normal: ["Normal", "Prüft neue oder geänderte Aussagen, Themen, Quellen und Verbindungen seit der letzten Prüfung."],
	deep: ["Ausführlich", "Prüft die ganze Karte mit Quellen, fachübergreifenden Herleitungen und Themenstruktur. Braucht mehr Tokens."],
} satisfies Record<ReviewLevel, string[]>;

type Action =
	| ({ action: "start"; level: ReviewLevel; messages?: string[]; id?: string } & ChatSettings)
	| { action: "apply"; id: string; indices: number[] }
	| ({ action: "resume"; id: string; switchModel: boolean } & ChatSettings)
	| { action: "cancel" | "dismiss" | "undo"; id: string };

export function GraphReviewControl({ nodes, clusters, onRearrange }: { onRearrange?: () => void; nodes: GraphNode[]; clusters: Cluster[] }) {
	const [chat, setChatMode] = useState(false);
	const [draft, setDraft] = useState("");
	const [history, setHistory] = useState<string[]>([]);
	const [level, setLevel] = useState<ReviewLevel>("normal");
	const [switchModel, setSwitchModel] = useState(false);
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
	const { close, open: openPanel, active: open, render } = useGraphPanel(chat ? "Graph-Chat" : "Aufräumen");
	const otherJob = job && !!job.chat !== chat;
	const changes = job?.phase === "ready" && job.chat?.changes;
	const input = useRef<HTMLTextAreaElement>(null);
	const conversation = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = conversation.current;
		const transcript = el?.querySelector<HTMLElement>("[data-transcript]");
		if (el && transcript) el.scrollTop = Math.max(0, transcript.offsetHeight - el.clientHeight + 48);
	}, [history, job?.phase, open, chat]);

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
			if (action?.action === "start" && action.messages) {
				setDraft("");
				setHistory(prev => job?.chat ? [...prev, ...action.messages!.slice(-3, -1)] : prev);
			} else if (change === "start" || change === "resume" || change === "dismiss") {
				setSwitchModel(false);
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
				close();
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
	}, [job, close]);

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
	function show(asChat: boolean) {
		setChatMode(asChat);
		openPanel();
		if (!busy) void load();
	}
	const applied = job?.applied?.length ?? 0;
	const hasPreview = job?.phase === "ready" && job.suggestions.length > 0;
	const byId = useMemo(() => new Map(hasPreview ? nodes.map(n => [n.id, n] as const) : []), [nodes, hasPreview]);
	const topics = useMemo(() => new Map(clusters.map(c => [c.id, c])), [clusters]);
	const membership = useMemo(() => {
		const map = new Map<string, Cluster[]>();
		if (hasPreview) for (const c of clusters) for (const id of c.members) map.set(id, [...(map.get(id) ?? []), c]);
		return map;
	}, [clusters, hasPreview]);
	const missing = job?.suggestions.some(s => s.kind === "title" ? !topics.has(s.id) : idsFor(s).some(id => !byId.has(id)));
	return (
		<>
			<span className="sr-only" role="status">{notice}</span>
			<span className="mx-0.5 h-4 border-l" />
			{[false, true].map(asChat => {
				const label = asChat ? "Graph-Chat" : "Aufräumen";
				const Icon = asChat ? MessageSquareIcon : BrushCleaningIcon;
				const owns = job && !!job.chat === asChat;
				return <Hint key={label} label={owns && running ? "Prüfung läuft" : owns && (hasPreview || changes) ? "Vorschläge prüfen" : label} side="bottom">
					<button type="button" aria-label={label} aria-pressed={open && chat === asChat} data-testid={asChat ? "graph-chat" : "graph-review"}
						className="relative flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground transition-colors hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground"
						onClick={() => show(asChat)}>
						{owns && running ? <Loader2Icon className="size-3.5 animate-spin" /> : <Icon className="size-3.5" />}
						<span className="@max-[48rem]/graph:sr-only">{label}</span>
						{owns && (hasPreview || changes || applied > 0) && <span className="absolute top-0 right-0 size-1.5 rounded-full bg-primary" />}
					</button>
				</Hint>;
			})}
			{render(otherJob ? <div className="space-y-4 p-4">
				<p>{job.chat ? "Im Graph-Chat" : "Beim Aufräumen"} {running ? "läuft noch eine Prüfung." : "liegt noch ein Ergebnis vor."}</p>
				<Button size="sm" onClick={() => show(!chat)}>{job.chat ? "Zum Graph-Chat" : "Zum Aufräumen"}</Button>
			</div> : <>
				<div ref={chat ? conversation : undefined} className="min-h-24 flex-1 space-y-4 overflow-y-auto p-4">
					{error && <div role="alert" className="text-xs text-destructive">
						{error} <button type="button" className="underline" onClick={() => void load()}>Neu laden</button>
					</div>}
					{!status && !error && <p role="status">Laden…</p>}
					{chat && history.length > 0 && !job && <Button className="ml-auto flex" size="xs" variant="ghost"
						onClick={() => { setHistory([]); setDraft(""); }}>Neuer Chat</Button>}
					{chat && <div data-transcript="" aria-live="polite" className="space-y-4 font-sans text-base whitespace-pre-wrap wrap-anywhere">
						{!history.length && !job && <div className="space-y-2 py-2">
							<h2 className="mb-3 text-xl font-semibold">Was möchtest du im Graphen ändern?</h2>
							{["Ordne eine Datei einem früheren Fach zu.", "Welche Themen überschneiden sich?", "Finde doppelte Knoten und fasse sie zusammen."].map(example =>
								<button type="button" key={example} disabled={busy || draft.length + example.length + 1 > 2400} className="flex w-full items-center justify-between gap-3 border-b py-2 text-left text-foreground/80 hover:text-foreground"
									onClick={() => { setDraft(draft ? draft + "\n" + example : example); input.current?.focus(); }}>{example}<ArrowUpLeftIcon className="size-4 shrink-0 text-muted-foreground" /></button>)}
						</div>}
						{[...history, ...(job?.chat ? [job.chat.question, job.phase === "ready" ? job.chat.answer : undefined] : [])].map((line, i) =>
							line && <p key={i} className={i % 2 ? "pr-4" : "ml-auto w-fit max-w-[88%] rounded-xl bg-accent px-3 py-2"}>{line}</p>)}
						{changes && <div className="space-y-1 rounded-lg border p-3 text-xs">
							{changes.map((line, i) => <p key={i}>{line}</p>)}
							<p className="pt-1 text-muted-foreground">Fachänderungen gelten appweit. Rückgängig wirkt nur auf den Graphen, einschliesslich der Zuordnungen.</p>
						</div>}
					</div>}
					{status && !job && <>
						{!chat && <>
							<h2 className="font-sans text-xl font-semibold">Wissensgraph aufräumen</h2>
							<p className="font-sans text-base text-foreground/75">Ordnet Themen, vereinheitlicht Namen, führt Duplikate zusammen und prüft Verbindungen.</p>
							<fieldset disabled={busy} className="min-w-0 disabled:opacity-50">
								<legend className="mb-2 font-medium">Prüftiefe</legend>
								<div className="grid grid-cols-[1fr_1fr_1.5fr] rounded-lg bg-card p-1">
									{(Object.keys(levels) as ReviewLevel[]).map(key => (
										<label key={key} className="cursor-pointer rounded-md py-2 text-center text-xs text-foreground/70 transition-colors hover:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring has-checked:bg-primary has-checked:font-medium has-checked:text-primary-foreground">
											<input type="radio" name="review-level" value={key} checked={level === key} onChange={() => setLevel(key)} className="sr-only" />
											{levels[key][0]}
										</label>
									))}
								</div>
								<p aria-live="polite" className="mt-2 font-sans text-base text-foreground/75">{levels[level][1]}</p>
							</fieldset>
						</>}
						{!chat && <GraphModelPicker task="review" model={model} onModelChange={setModel} disabled={busy}
							thinkingLevel={thinkingLevel} onThinkingChange={setThinkingLevel} />}
						{!chat && onRearrange && <Button variant="outline" className="w-full text-xs" onClick={onRearrange}>Graph nach Themen neu anordnen</Button>}
						{!chat && last && <div className="flex flex-wrap items-center justify-between gap-1 border-t pt-3 text-xs">
							<span className="text-muted-foreground">Letzter Lauf · {new Date(last.createdAt).toLocaleDateString("de-CH")} · {last.count} {last.count === 1 ? "Änderung" : "Änderungen"}</span>
							<Button size="sm" variant="ghost" disabled={busy} onClick={() => void load({ action: "undo", id: last.id })}>
								<Undo2Icon /> Rückgängig
							</Button>
						</div>}
					</>}
					{job && <>
						<div role="status" className="text-xs text-muted-foreground">
							{levels[job.level][0]}{job.total > 0 && ` · ${job.done} von ${job.total} Abschnitten geprüft`}
							{job.tokens > 0 && ` · ${job.tokens.toLocaleString("de-CH")} Tokens`}
						</div>
						{job.usage && <details className="text-xs text-foreground/75">
							<summary className="cursor-pointer">{job.usage.calls} Modellaufrufe · {job.retries ?? 0} automatische Wiederholungen</summary>
							<dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 tabular-nums">
								<dt>Eingabe ohne Cache</dt><dd>{job.usage.input.toLocaleString("de-CH")}</dd>
								<dt>Ausgabe</dt><dd>{job.usage.output.toLocaleString("de-CH")}</dd>
								<dt>Aus Cache gelesen</dt><dd>{job.usage.read.toLocaleString("de-CH")}</dd>
								<dt>In Cache geschrieben</dt><dd>{job.usage.write.toLocaleString("de-CH")}</dd>
							</dl>
						</details>}
						{running && <div className="space-y-2">
							<progress aria-label="Prüffortschritt" value={job.total ? job.done : undefined} max={job.total || 1} className="h-1 w-full accent-primary" />
							{job.retry && <p role="status">{job.retry}</p>}
							<p>Du kannst das Fenster schliessen. Die Prüfung läuft weiter.</p>
						</div>}
						{job.saveError && <p role="alert">{job.saveError}</p>}
						{job.canResume && !job.saveError && <p>Die geprüften Abschnitte sind lokal gespeichert. Du kannst mit einem anderen Modell fortsetzen, solange der Graph unverändert bleibt.</p>}
						{job.phase === "failed" && job.error && <p role="alert">{job.error}</p>}
						{job.canResume && <>
							<p className="text-xs">Fortsetzen mit {switchModel ? model?.name ?? "Standardmodell" : job.reviewModel ?? "bisherigem Modell"}</p>
							<Button size="sm" variant="outline" disabled={busy} onClick={() => setSwitchModel(!switchModel)}>
								{switchModel ? "Bisherige Auswahl behalten" : "Modell wechseln"}
							</Button>
							{switchModel && <GraphModelPicker task="review" model={model} onModelChange={setModel} disabled={busy}
								thinkingLevel={thinkingLevel} onThinkingChange={setThinkingLevel} />}
						</>}
						{applied > 0 && <details open={!hasPreview} className="border-y py-2 text-xs">
							<summary className="cursor-pointer font-medium">{applied} automatisch übernommen</summary>
							{job.applied?.map(({ label, reason }, index) => <div key={index} className="mt-2 wrap-anywhere">
								{label}<p className="text-muted-foreground">{reason}</p>
							</div>)}
						</details>}
						{job.phase === "ready" && !job.chat && !hasPreview && !applied && <p>{job.level === "normal" && !job.total ? "Seit der letzten Prüfung gibt es nichts Neues zu prüfen." : "Keine Änderungen vorgeschlagen."}</p>}
						{hasPreview && (missing ? <p role="alert">Der Graph hat sich geändert. Verwirf die Vorschläge und prüfe erneut.</p> : <>
							<p className="text-xs font-medium">Deine Entscheidung</p>
							{job.suggestions.some(s => s.kind === "group") ?
								<p className="text-xs text-muted-foreground">Der Graph ordnet eindeutig verknüpfte Knoten automatisch den bestätigten Themen zu. Deine Quellen bleiben erhalten.</p>
								: job.suggestions.some(s => s.kind === "title") && <p className="text-xs text-muted-foreground">Titel von Quellengruppen helfen bei der Suche. Chat- und Dateinamen bleiben erhalten.</p>}
							{job.suggestions.some(s => s.kind === "derive") && <p className="text-xs text-muted-foreground">Neue Herleitungen verbinden bestehende Aussagen.</p>}
							{job.suggestions.some(s => s.kind === "hide" || s.kind === "split") && <p className="text-xs text-muted-foreground">Ausblenden und Aufteilen ändern nur die Karte. Deine Quellen bleiben erhalten.</p>}
							<div className="flex items-center justify-between text-xs">
								<span>{selection.length} von {job.suggestions.length} ausgewählt</span>
								<Button size="xs" variant="ghost" disabled={busy} onClick={() => setSelection(selection.length ? [] : job.suggestions.map((_, i) => i))}>
									{selection.length ? "Auswahl aufheben" : "Alle auswählen"}
								</Button>
							</div>
							<div className="divide-y border-y">
								{job.suggestions.map((s, index) => (
									<ReviewItem key={index} suggestion={s} labels={job.labels} nodes={byId} membership={membership} cluster={s.kind === "title" ? topics.get(s.id) : undefined}
										checked={selection.includes(index)} disabled={busy}
										onToggle={checked => setSelection(prev => checked ? [...prev, index] : prev.filter(i => i !== index))} />
								))}
							</div>
						</>)}
					</>}
					{chat && !running && <details className="space-y-3">
						<summary className="cursor-pointer text-xs text-foreground/80">Modell, Denkstufe und Prüftiefe · {levels[level][0]}</summary>
						<label className="flex items-center justify-between text-xs">Prüftiefe
							<select disabled={busy} value={level} onChange={e => setLevel(e.target.value as ReviewLevel)} className="rounded border bg-card px-2 py-1">
								{Object.entries(levels).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
							</select></label>
						<GraphModelPicker task="review" model={model} onModelChange={setModel} disabled={busy}
							thinkingLevel={thinkingLevel} onThinkingChange={setThinkingLevel} />
					</details>}
				</div>
				{status && !job && !chat && <footer className="flex shrink-0 flex-col gap-3 border-t p-4">
					<p className="font-sans text-sm text-foreground/80">Eindeutige Änderungen gelten sofort. Bei fehlenden Belegen bleibt die Karte unverändert. Persönliche Entscheidungen triffst du. Du kannst den Lauf rückgängig machen.</p>
					<Button disabled={busy} onClick={() => void load({
						action: "start", level, model: model && { provider: model.provider, id: model.id }, thinkingLevel,
					})}>Prüfung starten</Button>
				</footer>}
				{job && <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-4 py-3">
					{applied > 0 && last?.id === job.id && <Button size="sm" variant="ghost" disabled={busy}
						onClick={() => void load({ action: "undo", id: job.id })}><Undo2Icon /> Durchlauf rückgängig</Button>}
					<Button size="sm" variant="ghost" disabled={busy} onClick={() => void load({ action: running ? "cancel" : "dismiss", id: job.id })}>
						{running ? "Prüfung abbrechen" : job.canResume ? "Prüfung verwerfen" : hasPreview || changes ? "Offene verwerfen" : job.chat ? "Fertig" : applied ? "Fertig" : "Zurück"}
					</Button>
					{job.canResume && <Button size="sm" disabled={busy} onClick={() => void load({ action: "resume", id: job.id, switchModel,
						...(switchModel && { model: model && { provider: model.provider, id: model.id }, thinkingLevel }) })}>Fortsetzen</Button>}
					{(hasPreview || changes) && !missing && <Button size="sm" disabled={busy || (!changes && !selection.length)}
						onClick={() => void load({ action: "apply", id: job.id, indices: selection })}>{changes ? "Fächer & Auswahl übernehmen" : "Auswahl übernehmen"}</Button>}
				</footer>}
				{chat && !running && <div className="shrink-0 space-y-2 border-t p-4">
					<p className="text-xs text-muted-foreground">{changes || hasPreview ? "Eine neue Nachricht ersetzt offene Vorschläge." : "Eindeutige Graphänderungen gelten sofort. Fachänderungen bestätigst du."}</p>
					<div className="flex items-end gap-2 rounded-xl border bg-card p-2 focus-within:ring-1 focus-within:ring-ring">
						<textarea ref={input} rows={2} maxLength={2400} aria-label="Nachricht an den Graph-Chat"
							className="min-w-0 flex-1 resize-none bg-transparent px-1 font-sans text-base outline-none"
							placeholder="Nachricht an den Graph-Chat …"
							value={draft} onChange={e => setDraft(e.target.value)}
							onKeyDown={e => {
								if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
							}} />
						<Button size="icon-sm" aria-label="Senden" disabled={busy || !draft.trim()} onClick={send}><ArrowUpIcon /></Button>
					</div>
				</div>}
			</>)}
		</>
	);
}

function idsFor(s: Exclude<ReviewSuggestion, { kind: "title" }>) {
	if ("members" in s) return s.members;
	if ("relation" in s) return [s.from, s.to];
	if (s.kind === "assign") return [];
	if ("id" in s) return [s.id];
	return s.kind === "merge" ? [s.from, s.into] : [...s.premises, s.conclusion];
}

function ReviewItem({ suggestion: s, labels, nodes, membership, cluster, checked, disabled, onToggle }: {
	labels?: Record<string, string>; membership: Map<string, Cluster[]>;
	suggestion: ReviewSuggestion; nodes: Map<string, GraphNode>; cluster?: Cluster; checked: boolean; disabled: boolean; onToggle: (checked: boolean) => void;
}) {
	const name = (id: string) => nodes.get(id)?.name ?? labels?.[id];
	const [expanded, setExpanded] = useState(false);
	const label = reviewLabel(s, id => s.kind === "title" ? cluster?.label ?? "Ohne Titel" : name(id) ?? id);
	const placement = (id: string) => membership.get(id)?.find(c => "members" in s && (!s.subjectId || s.subjectId === c.subjectId));
	const subject = "members" in s && placement(s.members[0]!)?.subjectTitle;
	return (
		<div className="space-y-1 py-3 pr-2 wrap-anywhere">
			<label className="flex cursor-pointer items-start gap-2">
				<input type="checkbox" checked={checked} disabled={disabled} onChange={e => onToggle(e.target.checked)} className="mt-1 accent-primary" />
				<span className="font-medium">{subject && <span className="font-normal text-muted-foreground">{subject} › </span>}{label}</span>
			</label>
			<p className="ml-5 text-xs text-muted-foreground">{s.reason}</p>
			<details className="ml-5 text-xs" onToggle={event => setExpanded(event.currentTarget.open)}>
				<summary className="cursor-pointer">{"members" in s ? "Knoten ansehen" : s.kind === "title" ? "Zugehörige Knoten" : s.kind === "assign" ? "Knoten der Quelle" : "id" in s ? "Aussage anzeigen" : "Aussagen vergleichen"}</summary>
				{expanded && s.kind === "split" && <ul className="mt-2 space-y-1">
					{s.parts.map(part => <li key={part.name}><strong>{part.name}</strong> · {part.statement}</li>)}
				</ul>}
				{expanded && (s.kind === "assign" ? <p className="mt-2">
					{[...nodes.values()].filter(n => n.provenance.some(p => p.chatId === s.id)).map(n => n.name).join(", ")}
				</p> : "members" in s ? <ul className="mt-2 space-y-1">
					{s.members.map(id => {
						const previous = placement(id);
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
