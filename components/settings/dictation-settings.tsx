"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { DICTATION_ENGINES, GROQ_DICTATION_MODELS, isDictationEngineId, isGroqDictationModel, normalizeBaseUrl, type LocalSttStatus } from "@/src/core";
import { useDictationLanguage } from "@/components/dictation-preference";
import { useDictationActive } from "@/components/dictation-state";
import { SettingsMenuTrigger, SettingsRow } from "./controls";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";

/** Small fixed catalog, using the same shell and keyboard behavior as the
 * other settings menus. No search box needed for two or five choices. */
function DictationChoiceMenu({ label, selected, choices, placeholder, testid, disabled, onPick }: {
	label: string;
	selected: string;
	choices: readonly { id: string; label: string }[];
	placeholder: string;
	testid: string;
	disabled: boolean;
	onPick: (id: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const interactions = useInteractionLayers();
	useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
	useEffect(() => {
		if (!open) return;
		const dismiss = (event: PointerEvent) => {
			const popup = interactions.getTopLayer();
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== triggerRef.current || !interactions.isElementEligible(popup.rootRef.current)) return;
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (!triggerRef.current?.contains(target) && !popup.rootRef.current?.contains(target)) setOpen(false);
		};
		document.addEventListener("pointerdown", dismiss);
		return () => document.removeEventListener("pointerdown", dismiss);
	}, [open, interactions]);
	return <>
		<SettingsMenuTrigger ref={triggerRef} value={choices.find(choice => choice.id === selected)?.label ?? placeholder}
			aria-label={label} aria-expanded={open && !disabled} data-testid={testid} disabled={disabled}
			className="min-w-20 max-w-[65%]" onClick={() => setOpen(value => !value)} />
		{open && !disabled && <MenuShell anchorRef={triggerRef} testid={`${testid}-menu`} preferredSide="down"
			menuClass="flex w-64 max-w-[calc(100vw-1rem)] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
			onClose={reason => { setOpen(false); if (reason === "escape") triggerRef.current?.focus(); return "closed"; }}>
			{choices.map(choice => <button title={`${choice.label} für das Diktat wählen`} type="button" key={choice.id} data-testid={`${testid}-${choice.id}`}
				className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-card-foreground ${selected === choice.id ? "bg-muted/60" : ""}`}
				onClick={() => { setOpen(false); triggerRef.current?.focus(); onPick(choice.id); }}>
				<span>{choice.label}</span>{selected === choice.id && <span aria-hidden>✓</span>}
			</button>)}
		</MenuShell>}
	</>;
}

export function DictationEngineSetting() {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	const selected = preference.selectedEngine ?? "";
	const placeholder = preference.section === undefined ? "Wird geladen…" : preference.selectedEngine === undefined ? "Dienst nicht bestätigt" : "Dienst wählen";
	const disabled = active || preference.saving || preference.section === undefined;
	return <>
		<SettingsRow label="Dienst" dimmed={active} testid="row-dictation-engine">
			<DictationChoiceMenu label="Diktierdienst" selected={selected} choices={DICTATION_ENGINES} placeholder={placeholder}
				testid="dictation-engine" disabled={disabled} onPick={value => {
					if (isDictationEngineId(value)) void preference.savePatch({ engine: value });
				}} />
		</SettingsRow>
		{preference.error && <p role="alert" className="text-xs text-destructive">{preference.error}</p>}
	</>;
}

export function GroqDictationModelSetting() {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	return <SettingsRow label="Modell" dimmed={active}>
		<DictationChoiceMenu label="Diktiermodell von Groq" selected={preference.section?.groqModel ?? GROQ_DICTATION_MODELS[0]}
			choices={GROQ_DICTATION_MODELS.map(model => ({ id: model, label: model }))} placeholder="Modell wählen"
			testid="dictation-groq-model" disabled={active || preference.saving} onPick={value => {
				if (isGroqDictationModel(value)) void preference.savePatch({ groqModel: value });
			}} />
	</SettingsRow>;
}

const actionClass = "shrink-0 rounded-sm border border-border px-2 py-1 text-xs hover:border-muted-foreground disabled:opacity-40";
const inputClass = "min-w-0 w-48 max-w-[65%] rounded-sm border border-border bg-background px-2 py-1 text-xs";
function mb(bytes: number) { return `${Math.round(bytes / 1_000_000)} MB`; }

export function ParakeetDictationSettings() {
	const active = useDictationActive();
	const [status, setStatus] = useState<LocalSttStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	// Serialized polls and mutations: a delayed GET cannot overwrite an action.
	const generation = useRef(0);
	const mutating = useRef(false);
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const poll = async () => {
			if (mutating.current) { timer = setTimeout(poll, 1000); return; }
			const gen = generation.current;
			try {
				const response = await fetch("/api/stt/local");
				if (!response.ok) throw new Error("Sprachmodell konnte nicht geprüft werden.");
				const next = await response.json() as LocalSttStatus;
				if (!cancelled && gen === generation.current) { setStatus(next); setError(null); }
			} catch {
				if (!cancelled && gen === generation.current) setError("Sprachmodell konnte nicht geprüft werden.");
			} finally { if (!cancelled) timer = setTimeout(poll, 1000); }
		};
		void poll();
		return () => { mounted.current = false; cancelled = true; clearTimeout(timer); };
	}, []);
	async function action(method: "POST" | "DELETE") {
		if (mutating.current) return;
		mutating.current = true;
		const gen = ++generation.current;
		setBusy(true); setError(null);
		try {
			const response = await fetch("/api/stt/local/model", { method });
			if (!response.ok) throw new Error("Sprachmodell konnte nicht geändert werden.");
			const next = await response.json() as LocalSttStatus;
			if (mounted.current && gen === generation.current) setStatus(next);
		} catch (error) {
			if (mounted.current) setError(error instanceof Error ? error.message : "Sprachmodell konnte nicht geändert werden.");
		} finally {
			mutating.current = false;
			if (mounted.current) setBusy(false);
		}
	}
	const model = status?.model;
	return <>
		<SettingsRow label="Parakeet TDT 0.6B v3" hint={model?.state === "downloading" ? `${mb(model.receivedBytes)} von ${mb(model.totalBytes)} heruntergeladen…` : model?.state === "ready" ? `Bereit · ${mb(model.totalBytes)}` : model ? `Herunterladen · ${mb(model.totalBytes)}` : "Modell wird geprüft…"}>
			{model && <button title={model.state === "missing" ? "Diktiermodell herunterladen" : model.state === "downloading" ? "Download abbrechen" : "Heruntergeladenes Diktiermodell entfernen"} type="button" disabled={active || busy} className={actionClass + (model.state === "ready" ? " danger-action" : "")} onClick={() => void action(model.state === "missing" ? "POST" : "DELETE")}>
				{model.state === "missing" ? "Herunterladen" : model.state === "downloading" ? "Abbrechen" : "Entfernen"}
			</button>}
		</SettingsRow>
		{model?.state === "downloading" && <progress aria-label="Download des Sprachmodells" className="h-1 w-full" max={model.totalBytes} value={model.receivedBytes} />}
		<SettingsRow label="Diktiersprache" hint="25 europäische Sprachen"><span className="text-xs text-muted-foreground">Automatisch</span></SettingsRow>
		<p className="text-[11px] text-muted-foreground/70">Die Aufnahme wird auf dem Gerät verarbeitet, auf dem Hliddal Lernprogramm läuft. Es wird kein Cloud-Dienst verwendet.</p>
		{(error || (model?.state === "missing" && model.error)) && <p role="alert" className="text-xs text-destructive">{error || (model?.state === "missing" && model.error)}</p>}
	</>;
}

export function CustomDictationSettings({ shown, expanded, onToggle, onFold }: {
	shown: boolean;
	expanded: boolean;
	onToggle: () => void;
	onFold: () => void;
}) {
	const preference = useDictationLanguage();
	const active = useDictationActive();
	const interactions = useOptionalInteractionLayers();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const urlRef = useRef<HTMLInputElement>(null);
	const editing = shown && expanded;
	useEffect(() => {
		if (editing && isInteractionScopeEligible(urlRef.current, interactions)) urlRef.current?.focus();
	}, [editing, interactions]);
	const savedUrl = preference.section?.customBaseUrl ?? "";
	const savedModel = preference.section?.customModel ?? "";
	const [url, setUrl] = useState(savedUrl);
	const [model, setModel] = useState(savedModel);
	const [key, setKey] = useState("");
	const [present, setPresent] = useState<boolean | null>(null);
	const [busy, setBusy] = useState(false);
	const keyMutating = useRef(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => { setUrl(savedUrl); setModel(savedModel); setKey(""); }, [savedUrl, savedModel]);
	useEffect(() => {
		// Switching engines during an accepted key write must not start a
		// read whose older response can later overwrite that acknowledgement.
		if (busy) return;
		let stale = false;
		setPresent(null);
		if (shown && savedUrl) void fetch("/api/stt/custom-key").then(async response => {
			if (!response.ok) throw new Error();
			const result = await response.json() as { keyPresent: boolean };
			if (!stale) setPresent(result.keyPresent);
		}).catch(() => { if (!stale) setError("Schlüssel für die Transkription konnte nicht geprüft werden."); });
		return () => { stale = true; };
	}, [savedUrl, shown, busy]);
	const dirty = url !== savedUrl || model !== savedModel;
	const locked = active || preference.saving || busy;
	const canSaveKey = !locked && !dirty && present !== null && Boolean(key.trim());
	function fold() {
		onFold();
		if (isInteractionScopeEligible(triggerRef.current, interactions)) triggerRef.current?.focus();
	}
	function cancel() {
		setUrl(savedUrl); setModel(savedModel); setKey(""); setError(null);
		fold();
	}
	function fieldKey(event: KeyboardEvent<HTMLInputElement>, action: () => void) {
		if (event.defaultPrevented || event.nativeEvent.isComposing || !isInteractionScopeEligible(event.currentTarget, interactions)) return;
		if (event.key === "Escape") {
			interactions?.claimEscape(event);
			event.preventDefault();
			fold();
		} else if (event.key === "Enter") {
			event.preventDefault();
			action();
		}
	}
	async function saveEndpoint() {
		if (locked || !dirty) return;
		const base = normalizeBaseUrl(url);
		if (!base || !model.trim()) { setError("Gib eine HTTP(S)-Basis-URL und einen Modellnamen ein."); return; }
		setError(null);
		if (await preference.savePatch({ customBaseUrl: base, customModel: model.trim() })) { setUrl(base); setModel(model.trim()); }
	}
	async function changeKey(method: "PUT" | "DELETE") {
		if (keyMutating.current || locked || dirty || (method === "PUT" ? !canSaveKey : !present)) return;
		keyMutating.current = true;
		setBusy(true); setError(null);
		try {
			const response = await fetch("/api/stt/custom-key", { method, headers: { "content-type": "application/json" }, body: JSON.stringify({ baseUrl: savedUrl, ...(method === "PUT" ? { key } : {}) }) });
			const result = await response.json() as { keyPresent?: boolean; message?: string };
			if (!response.ok || typeof result.keyPresent !== "boolean") throw new Error(result.message ?? "Schlüssel für die Transkription konnte nicht gespeichert werden.");
			setPresent(result.keyPresent); setKey("");
		} catch (error) { setError(error instanceof Error ? error.message : "Schlüssel für die Transkription konnte nicht gespeichert werden."); }
		finally { keyMutating.current = false; setBusy(false); }
	}
	// Returning no DOM while keeping this owner mounted preserves private
	// drafts without leaving hidden credential fields or interaction targets.
	if (!shown) return null;
	return <div>
		<button title="Transkriptionsserver und Schlüssel einrichten" ref={triggerRef} type="button" data-testid="dictation-custom-editor-toggle" aria-expanded={editing} onClick={onToggle}
			className="flex w-full items-center justify-between gap-3 rounded-sm px-1 py-1.5 text-left text-xs transition-colors hover:bg-accent/50">
			<span className="font-ui text-foreground">Transkriptionsserver</span>
			<span className="max-w-[60%] truncate font-mono text-[11px] text-muted-foreground">{savedUrl || "Nicht eingerichtet"}</span>
		</button>
		{editing && <div data-testid="dictation-custom-editor" className="flex flex-col gap-2">
			<SettingsRow label="Basis-URL" hint="OpenAI-kompatible Basis-URL, bei Bedarf mit /v1">
				<input ref={urlRef} type="text" className={inputClass} aria-label="Basis-URL des Transkriptionsservers" value={url} maxLength={2048} disabled={locked} onChange={e => setUrl(e.target.value)} onKeyDown={e => fieldKey(e, () => void saveEndpoint())} placeholder="http://localhost:8000/v1" />
			</SettingsRow>
			<SettingsRow label="Modell">
				<input type="text" className={inputClass} aria-label="Modell des Transkriptionsservers" value={model} maxLength={256} disabled={locked} onChange={e => setModel(e.target.value)} onKeyDown={e => fieldKey(e, () => void saveEndpoint())} />
			</SettingsRow>
			{dirty && <div className="flex justify-end gap-2"><button title="Serveradresse speichern" type="button" className={actionClass} disabled={locked} onClick={() => void saveEndpoint()}>Speichern</button></div>}
			{savedUrl && <>
				<SettingsRow label="API-Schlüssel" hint="Optional, an diesen Server gebunden">
					<input className={inputClass} aria-label="Schlüssel für den Transkriptionsserver" type="password" value={key} disabled={locked || dirty || present === null} onChange={e => setKey(e.target.value)} onKeyDown={e => fieldKey(e, () => void changeKey("PUT"))} placeholder={present ? "Eingerichtet" : "Nicht hinterlegt"} autoComplete="off" />
				</SettingsRow>
				<div className="flex justify-end gap-2">
					{present && <button title="Gespeicherten Transkriptionsschlüssel entfernen" type="button" className={actionClass + " danger-action"} disabled={locked || dirty} onClick={() => void changeKey("DELETE")}>Schlüssel löschen</button>}
					<button title="Transkriptionsschlüssel speichern" type="button" className={actionClass} disabled={!canSaveKey} onClick={() => void changeKey("PUT")}>Schlüssel speichern</button>
				</div>
			</>}
			<div className="flex justify-end"><button title="Änderungen verwerfen" type="button" className={actionClass} disabled={locked} onClick={cancel}>Abbrechen</button></div>
			<p className="text-[11px] text-muted-foreground/70">Deine Aufnahme wird an diesen Server gesendet. «localhost» bezeichnet das Gerät, auf dem Hliddal Lernprogramm läuft.</p>
			{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		</div>}
	</div>;
}
