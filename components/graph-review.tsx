"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrushCleaningIcon, ChevronDownIcon, Loader2Icon, Undo2Icon } from "lucide-react";
import { ANTIGRAVITY_PROVIDER, type ChatSettings, type Cluster, type GraphNode, type ModelCatalogEntry, type ReviewLevel, type ReviewStatus, type ReviewSuggestion } from "@/src/core";
import { ToolContentResponse } from "./ai-elements/message";
import { HostCloseButton } from "./host-close-button";
import { HostDialog } from "./host-dialog";
import { MODEL_CATALOG_LOAD_ERROR, useModelCatalog } from "./model-catalog";
import { ModelMenuList, ThinkingMenuList, thinkingLabel } from "./settings/model-menu";
import { defaultOrderLevel } from "./thinking-default";
import { Button } from "./ui/button";
import { Hint } from "./ui/hint";

const levels = {
	quick: ["Zügig", "Auffällige Knoten und naheliegende Verbindungen"],
	normal: ["Normal", "Alle Aussagen in thematischen Gruppen"],
	deep: ["Ausführlich", "Gesamter Graph, auch über Quellen hinweg und mit verfügbaren Chatstellen · hoher Tokenverbrauch"],
} satisfies Record<ReviewLevel, string[]>;

type Action =
	| ({ action: "start"; level: ReviewLevel } & ChatSettings)
	| { action: "apply"; id: string; indices: number[] }
	| { action: "cancel" | "dismiss" | "undo"; id: string };

export function GraphReviewControl({ nodes, clusters }: { nodes: GraphNode[]; clusters: Cluster[] }) {
	const [open, setOpen] = useState(false);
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
			if (next.job?.id !== job?.id) setSelection([]);
			const change = action?.action;
			if (change === "start") {
				setModel(undefined);
				setThinkingLevel(undefined);
			}
			if (change === "apply" || change === "undo") {
				setOpen(false);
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

	const title = "Wissensgraph aufräumen";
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
					<span className="@max-[48rem]/graph:sr-only">{hasPreview ? "Vorschläge" : "Aufräumen"}</span>
					{hasPreview && <span className="absolute top-0 right-0 size-1.5 rounded-full bg-primary" />}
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
				{status && !job && <>
					<div className="min-h-0 space-y-3 overflow-y-auto">
						<p className="text-muted-foreground">Die KI prüft Themengruppen, Namen, Duplikate und Herleitungen im gesamten Graphen. Du wählst aus, was du übernimmst.</p>
						<fieldset disabled={busy} className="space-y-1 disabled:opacity-50">
							<legend className="sr-only">Prüftiefe</legend>
							{(Object.keys(levels) as ReviewLevel[]).map(key => (
								<label key={key} className="flex cursor-pointer items-start gap-3 rounded-lg border border-transparent p-2.5 hover:bg-accent has-checked:border-primary/40 has-checked:bg-primary/5">
									<input type="radio" name="review-level" value={key} checked={level === key} onChange={() => setLevel(key)} className="mt-1 accent-primary" />
									<span>{levels[key][0]}<span className="block text-xs text-muted-foreground">{levels[key][1]}</span></span>
								</label>
							))}
						</fieldset>
						<ReviewModelPicker model={model} onModelChange={setModel} disabled={busy}
							thinkingLevel={thinkingLevel} onThinkingChange={setThinkingLevel} />
						{last && <div className="flex flex-wrap items-center justify-between gap-1 border-t pt-3 text-xs">
							<span className="text-muted-foreground">Zuletzt übernommen · {new Date(last.createdAt).toLocaleDateString("de-CH")} · {last.count} {last.count === 1 ? "Änderung" : "Änderungen"}</span>
							<Button size="sm" variant="ghost" disabled={busy} onClick={() => void load({ action: "undo", id: last.id })}>
								<Undo2Icon /> Rückgängig
							</Button>
						</div>}
					</div>
					<footer className="flex justify-end">
						<Button size="sm" disabled={busy} onClick={() => void load({
							action: "start", level, model: model && { provider: model.provider, id: model.id }, thinkingLevel,
						})}>Prüfung starten</Button>
					</footer>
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
					{job.phase === "ready" && !hasPreview && <p>Keine Änderungen vorgeschlagen.</p>}
					{hasPreview && (missing ? <p role="alert">Der Graph hat sich geändert. Verwirf die Vorschläge und prüfe erneut.</p> : <>
						{job.suggestions.some(s => s.kind === "group") ?
							<p className="text-xs text-muted-foreground">Der Graph ordnet eindeutig verknüpfte Knoten automatisch den bestätigten Themen zu. Deine Quellen bleiben erhalten.</p>
							: job.suggestions.some(s => s.kind === "title") && <p className="text-xs text-muted-foreground">Thementitel gelten nur im Graphen. Chat- und Dateinamen bleiben erhalten.</p>}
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
						<Button size="sm" variant="ghost" disabled={busy} onClick={() => void load({ action: running ? "cancel" : "dismiss", id: job.id })}>
							{running ? "Prüfung abbrechen" : hasPreview ? "Vorschläge verwerfen" : "Zurück"}
						</Button>
						{hasPreview && !missing && <Button size="sm" disabled={busy || !selection.length}
							onClick={() => void load({ action: "apply", id: job.id, indices: selection })}>Auswahl übernehmen</Button>}
					</footer>
				</>}
			</HostDialog>}
		</>
	);
}

function ReviewModelPicker({ model, onModelChange, thinkingLevel, onThinkingChange, disabled }: {
	model?: ModelCatalogEntry;
	onModelChange: (model: ModelCatalogEntry | undefined) => void;
	thinkingLevel: ChatSettings["thinkingLevel"];
	onThinkingChange: (level: ChatSettings["thinkingLevel"]) => void;
	disabled: boolean;
}) {
	const [menu, setMenu] = useState<"model" | "thinking">();
	const trigger = useRef<HTMLButtonElement>(null);
	const thinkingTrigger = useRef<HTMLButtonElement>(null);
	const { catalog, failed, refresh } = useModelCatalog();
	const standard = catalog?.rolePins?.auditor;
	const selected = model ?? standard?.model;
	const models = catalog?.models.filter(entry => entry.provider !== ANTIGRAVITY_PROVIDER);
	const defaultModel = models?.find(entry => entry.provider === standard?.model.provider && entry.id === standard.model.id);
	const defaultName = defaultModel?.name ?? standard?.model.id;
	const supportedLevels = (model ?? defaultModel)?.supportedLevels ?? [];
	const automatic = (!model ? standard?.thinkingLevel : undefined) ?? defaultOrderLevel(supportedLevels);
	const choose = (entry?: ModelCatalogEntry) => {
		onModelChange(entry);
		if (thinkingLevel && !(entry ?? defaultModel)?.supportedLevels.includes(thinkingLevel)) onThinkingChange(undefined);
		setMenu(undefined);
		trigger.current?.focus();
	};
	const chooseThinking = (level?: ChatSettings["thinkingLevel"]) => {
		onThinkingChange(level);
		setMenu(undefined);
		thinkingTrigger.current?.focus();
	};

	return <div className="space-y-2 border-t pt-3">
		<div className="flex flex-wrap items-center justify-between gap-2">
			<span className="font-medium">Modell für diese Prüfung</span>
			<Button ref={trigger} size="sm" variant="outline" aria-expanded={menu === "model"} disabled={disabled}
				onClick={() => setMenu(menu === "model" ? undefined : "model")}>
				<span className="max-w-56 truncate">{model?.name ?? (defaultName ? `Standard · ${defaultName}` : "Modell auswählen")}</span>
				<ChevronDownIcon />
			</Button>
		</div>
		{menu === "model" && <fieldset disabled={disabled} className="rounded-lg border bg-card p-2 text-xs">
			{model && <Button size="xs" variant="ghost" className="mb-1" onClick={() => choose()}>Standardmodell verwenden</Button>}
			{failed && <p className="px-2 py-1 text-destructive">
				{MODEL_CATALOG_LOAD_ERROR} <button type="button" className="underline" onClick={refresh}>Neu laden</button>
			</p>}
			{(models || !failed) && <ModelMenuList models={models} effectiveId={selected?.id} effectiveProvider={selected?.provider}
				onPick={choose} />}
		</fieldset>}
		{supportedLevels.length > 1 && <>
			<div className="flex items-center justify-between gap-2">
				<span className="font-medium">Denkstufe</span>
				<Button ref={thinkingTrigger} size="sm" variant="outline" aria-expanded={menu === "thinking"} disabled={disabled}
					onClick={() => setMenu(menu === "thinking" ? undefined : "thinking")}>
					{thinkingLevel ? thinkingLabel(thinkingLevel) : `Standard · ${thinkingLabel(automatic)}`}
					<ChevronDownIcon />
				</Button>
			</div>
			{menu === "thinking" && <fieldset disabled={disabled} className="flex flex-col rounded-lg border bg-card p-2 text-xs">
				{thinkingLevel && <Button size="xs" variant="ghost" className="mb-1 self-start" onClick={() => chooseThinking()}>Standardstufe verwenden</Button>}
				<ThinkingMenuList levels={supportedLevels} effectiveLevel={thinkingLevel ?? automatic}
					onPick={level => chooseThinking(supportedLevels.find(supported => supported === level))} />
			</fieldset>}
		</>}
	</div>;
}

function idsFor(s: Exclude<ReviewSuggestion, { kind: "title" }>) {
	if (s.kind === "group") return s.members;
	if (s.kind === "rename") return [s.id];
	return s.kind === "merge" ? [s.from, s.into] : [...s.premises, s.conclusion];
}

function ReviewItem({ suggestion: s, nodes, membership, cluster, checked, disabled, onToggle }: {
	membership: Map<string, Cluster>;
	suggestion: ReviewSuggestion; nodes: Map<string, GraphNode>; cluster?: Cluster; checked: boolean; disabled: boolean; onToggle: (checked: boolean) => void;
}) {
	const name = (id: string) => nodes.get(id)?.name;
	const [expanded, setExpanded] = useState(false);
	const label = () => {
		switch (s.kind) {
			case "group": {
				const path = [membership.get(s.members[0]!)?.subjectTitle, s.parent].filter(Boolean).join(" › ");
				return <>{path && <span className="font-normal text-muted-foreground">{path} › </span>}{s.name}</>;
			}
			case "rename": return `Knoten · «${name(s.id)}» → «${s.name}»`;
			case "title": return `Thementitel · «${cluster?.label ?? "Ohne Titel"}» → «${s.name}»`;
			case "merge": return `«${name(s.from)}» mit «${name(s.into)}» zusammenführen`;
			case "derive": return `${s.premises.map(name).join(" ∧ ")} ⟹ ${name(s.conclusion)}`;
		}
	};
	return (
		<div className="space-y-1 py-3 pr-2 wrap-anywhere">
			<label className="flex cursor-pointer items-start gap-2">
				<input type="checkbox" checked={checked} disabled={disabled} onChange={e => onToggle(e.target.checked)} className="mt-1 accent-primary" />
				<span className="font-medium">{label()}</span>
			</label>
			<p className="ml-5 text-xs text-muted-foreground">{s.reason}</p>
			<details className="ml-5 text-xs" onToggle={event => setExpanded(event.currentTarget.open)}>
				<summary className="cursor-pointer">{s.kind === "group" ? `${s.members.length} Knoten ansehen` : s.kind === "title" ? "Zugehörige Knoten" : s.kind === "rename" ? "Aussage anzeigen" : "Aussagen vergleichen"}</summary>
				{expanded && (s.kind === "group" ? <ul className="mt-2 space-y-1">
					{s.members.map(id => {
						const previous = membership.get(id);
						return <li key={id}>{name(id)}{previous?.label && <span className="text-muted-foreground"> · bisher {[previous.parent, previous.label].filter(Boolean).join(" › ")}</span>}</li>;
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
