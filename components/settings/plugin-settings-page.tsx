"use client";

import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { PluginMountPoint } from "@/components/plugins";
import { PluginSettingsRows } from "@/components/plugin-ui-host";
import { useNotifyHub } from "@/components/server-events";
import { Button } from "@/components/ui/button";
import { communitySource, pluginVersionLabel, type PluginUpdateSettings } from "@/src/core";
import { SettingsRow, SettingsSection, Toggle } from "./controls";

/** Host package management is independent of author registration and activation. */
export function PluginSettingsPage({ plugin }: { plugin: FrontendPlugin }) {
	const { info, settings } = plugin;
	const name = info.manifest?.name ?? info.id;
	return <SettingsSection title={name} testid={`section-plugin-${info.id}`}>
		<div className="space-y-2" data-testid="plugin-update-settings">
			<p className="font-prose text-sm text-muted-foreground">{pluginVersionLabel(info.manifest?.version)}</p>
			{info.origin === "community" && <CommunityUpdateSettings id={info.id} reportedError={plugin.error} />}
		</div>
		{plugin.error && <p role="alert" className="break-words text-xs text-destructive">{plugin.error}</p>}
		{info.enabled && (plugin.phase === "loading" ? <p role="status" className="text-xs text-muted-foreground">Plugin-Einstellungen werden geladen…</p>
			: plugin.phase === "error" ? !plugin.error && <p role="alert" className="text-xs text-destructive">Plugin-Einstellungen konnten nicht geladen werden.</p>
				: !settings ? <p className="text-xs text-muted-foreground">Keine Einstellungen verfügbar.</p>
					: typeof settings === "function" ? <PluginMountPoint pluginId={info.id} mount={settings} label={`Einstellungen für ${name}`} />
						: <PluginSettingsRows schema={settings} />)}
	</SettingsSection>;
}

function CommunityUpdateSettings({ id, reportedError }: { id: string; reportedError?: string }) {
	const hub = useNotifyHub();
	const [settings, setSettings] = useState<PluginUpdateSettings>();
	const [readError, setReadError] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [submitError, setSubmitError] = useState<string>();
	const [savingAutomatic, setSavingAutomatic] = useState(false);
	const [automaticError, setAutomaticError] = useState<string>();
	const [refresh, setRefresh] = useState(0);
	const url = `/api/plugin-catalog/${encodeURIComponent(id)}/update`;
	useEffect(() => {
		let active: AbortController | undefined;
		const reload = () => {
			active?.abort();
			const { signal } = active = new AbortController();
			void (async () => {
				try {
					const response = await fetch(url, { signal });
					if (!response.ok) throw new Error("Update-Status konnte nicht gelesen werden.");
					const result: PluginUpdateSettings = await response.json();
					if (!signal.aborted) { setReadError(false); setSettings(result); }
				} catch { if (!signal.aborted) { setReadError(true); setSettings(undefined); } }
			})();
		};
		const unsubscribe = hub?.subscribe("plugins-changed", event => {
			if (event.communityEnabled === false) active?.abort();
			else reload();
		});
		const resync = hub?.onResync(reload);
		reload();
		return () => { unsubscribe?.(); resync?.(); active?.abort(); };
	}, [url, hub, refresh]);

	if (!settings) return readError ? <p role="alert" className="text-xs text-destructive">Update-Status konnte nicht geprüft werden.</p>
		: <p role="status" className="text-xs text-muted-foreground">Updates werden geprüft…</p>;
	if (settings.source === "core") return null;
	if (settings.source !== "catalog") return <>
		<p className="text-xs text-muted-foreground">{settings.source === "unverified" ? "Wiederherstellung des Updates prüfen" : settings.source === "manual" ? "Manuell installiert" : "Lokal geändert"}</p>
		{settings.failure && !reportedError?.includes(settings.failure) && <p role="alert" className="break-words text-xs text-destructive">{settings.failure}</p>}
	</>;

	const { repository, pending, offer, automaticUpdates, suppressedVersion } = settings;
	const busy = submitting || settings.staging;
	const next = offer?.sha256 !== pending?.sha256 ? offer : undefined;
	const available = next && `Version ${next.version} verfügbar`;
	const status = busy ? "Update wird heruntergeladen…" : settings.checking ? "Heruntergeladenes Update wird geprüft…"
		: pending ? pending.waiting ? `Version ${pending.version} wartet auf Abschluss` : "Bereit. Starte die App neu."
			: available ?? (settings.catalog === "up-to-date" ? "Aktuell" : settings.catalog === "no-compatible-release" ? "Keine kompatible Version vorhanden"
				: settings.catalog === "unavailable" ? "Katalog nicht verfügbar" : undefined);
	const failure = submitError ?? settings.failure;
	const hint = pending?.waiting ?? (pending && available);
	const update = async () => {
		if (!next || busy || settings.checking) return;
		setSubmitting(true); setSubmitError(undefined);
		try {
			// The host owns the download; navigating away does not withdraw it.
			const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sha256: next.sha256 }) });
			if (!response.ok) setSubmitError((await response.json()).error ?? "Update konnte nicht vorbereitet werden.");
		} catch { setSubmitError("Update konnte nicht vorbereitet werden."); }
		finally { setSubmitting(false); setRefresh(value => value + 1); }
	};
	const setAutomatic = async (enabled: boolean) => {
		setSavingAutomatic(true); setAutomaticError(undefined);
		try {
			const response = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ automaticUpdates: enabled }) });
			if (!response.ok) throw new Error((await response.json()).error ?? "Automatische Updates konnten nicht gespeichert werden.");
			setSettings(previous => previous?.source === "catalog" ? { ...previous, automaticUpdates: enabled } : previous);
		} catch (error) { setAutomaticError(error instanceof Error ? error.message : "Automatische Updates konnten nicht gespeichert werden."); }
		finally { setSavingAutomatic(false); setRefresh(value => value + 1); }
	};
	return <>
		<a className="inline-flex max-w-full items-center gap-1.5 break-all font-prose text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
			href={communitySource(repository)} target="_blank" rel="noreferrer" aria-label={`Katalogquelle: ${repository}`}>
			{repository}<ExternalLink className="size-3 shrink-0" aria-hidden="true" />
		</a>
		<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-1">
			<div className="min-w-0 flex-[1_1_5.5rem]">
				{status && <span role="status" className="block break-words font-prose text-(length:--lh-prose-size)">{status}</span>}
				{hint && <span className="block break-words text-xs text-muted-foreground/70">{hint}</span>}
			</div>
			<Button title="Verfügbares Plugin-Update installieren" type="button" variant="outline" size="sm" className="shrink-0" disabled={!next || busy || settings.checking} onClick={() => void update()}>Jetzt aktualisieren</Button>
		</div>
		{failure && <p role="alert" className="break-words text-xs text-destructive">{failure}</p>}
		{suppressedVersion && <p className="break-words text-xs text-muted-foreground">Version {suppressedVersion} konnte nicht installiert werden. Diese Version wird nicht automatisch erneut versucht. Wähle «Jetzt aktualisieren» für einen neuen Versuch.</p>}
		{automaticUpdates !== undefined && <SettingsRow label="Automatische Updates" hint="Die App sucht beim Start und höchstens einmal täglich nach Updates. Geprüfte Updates werden beim nächsten Start installiert.">
			<Toggle label="Automatische Updates" checked={automaticUpdates} disabled={savingAutomatic} onChange={enabled => void setAutomatic(enabled)} />
		</SettingsRow>}
		{automaticError && <p role="alert" className="break-words text-xs text-destructive">{automaticError}</p>}
	</>;
}
