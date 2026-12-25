"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { BrailleSpinner } from "@/components/braille-spinner";
import { SettingsRow, Toggle } from "./controls.tsx";

/** Observational snapshot from electron/main.cjs; never updater permission. */
export type UpdateState = {
	status: "idle" | "checking" | "downloading" | "up-to-date" | "available" | "downloaded" | "error" | "disabled";
	version: string | null;
	revision: number;
	/** Published builds only announce versions. The learner installs them. */
	manual?: boolean;
	/** Installer of the available version for this system. */
	url?: string;
};

export const APP_VERSION = process.env.LH_VERSION ?? "";
const REPOSITORY = process.env.LH_REPOSITORY ?? "";
export const MANUAL_UPDATE_HINT = "Verfügbare Updates werden bei der Suche heruntergeladen und beim Beenden der App installiert.";
export const AUTO_UPDATE_HINT = "Die App sucht beim Start und alle 24 Stunden nach Updates. Wenn du die Suche deaktivierst, werden laufende und bereits heruntergeladene Updates weiterhin installiert.";
export const INSTALL_HINT = "Lade die Installationsdatei herunter, schliesse die App und installiere die neue Version. Deine Daten bleiben erhalten.";
export const NOTICE_HINT = "Die App fragt beim Start und alle 24 Stunden bei GitHub nach einer neuen Version. «Später» im Hinweis pausiert das für eine Woche.";
const UPDATE_ERROR = "Updates konnten nicht geprüft werden. Versuche es später erneut.";

/** Subscribe before requesting the snapshot. IPC replies and pushes can
 * cross; a revision prevents an older reply from hiding a newer event.
 * The banner shares this read-only observer so late loads recover too. */
export function useUpdateState() {
	const [state, setState] = useState<UpdateState | null>(null);
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		const lh = window.lh;
		if (!lh) return;
		let live = true;
		let revision = -1;
		const accept = (next: UpdateState) => {
			if (!live || next.revision < revision) return;
			revision = next.revision;
			setState(next);
			setFailed(false);
		};
		const off = lh.onUpdateStatus?.(accept);
		void lh.getUpdateState?.().then(accept).catch(() => {
			if (live && revision === -1) setFailed(true);
		});
		return () => { live = false; off?.(); };
	}, []);
	return { state, failed };
}

export function updateStatusText(state: UpdateState | null): string | null {
	switch (state?.status) {
		case "checking": return "Updates werden gesucht…";
		case "downloading": return state.version ? `Version ${state.version} wird heruntergeladen…` : "Update wird heruntergeladen…";
		case "up-to-date": return "Bei der letzten Prüfung wurde keine neuere Version gefunden.";
		case "available": return `Version ${state.version} ist verfügbar.`;
		case "downloaded": return `${state.version ? `Version ${state.version}` : "Ein Update"} ist bereit und wird beim Beenden der App installiert.`;
		case "error": return UPDATE_ERROR;
		default: return null;
	}
}

/** Version information is useful everywhere; update controls only belong
 * to a shell with an available updater. Opening this row never checks. */
export function UpdateSettings({
	autoUpdate,
	onAutoUpdateChange,
	version = APP_VERSION,
	repository = REPOSITORY,
}: {
	autoUpdate: boolean;
	onAutoUpdateChange: (on: boolean) => void;
	version?: string;
	repository?: string;
}) {
	const { state, failed } = useUpdateState();
	const [checkFailed, setCheckFailed] = useState(false);
	useEffect(() => setCheckFailed(false), [state]);
	const active = state !== null && state.status !== "disabled";
	const autoLabel = state?.manual ? "Neue Versionen melden" : "Automatische Updates";
	const busy = state?.status === "checking" || state?.status === "downloading";
	const status = state?.status === "downloaded" || state?.status === "available" ? updateStatusText(state)
		: failed || checkFailed ? UPDATE_ERROR : updateStatusText(state);
	const check = () => {
		setCheckFailed(false);
		void window.lh?.checkForUpdates?.().catch(() => setCheckFailed(true));
	};

	return (
		<>
			<SettingsRow
				label={`Version ${version || "unbekannt"}`}
				testid="row-version"
				hint={
					<>
						{status && <span className="block" role="status" data-testid="update-status">{status}</span>}
						{active && <span className="block">{state.manual ? INSTALL_HINT : MANUAL_UPDATE_HINT}</span>}
						{!active && <span className="block">Neue Versionen installierst du manuell.</span>}
						{repository && <span className="flex flex-wrap gap-x-3">
							<a href={`${repository}/releases`} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground" data-testid="release-notes">Versionshinweise</a>
							<a href={repository} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">Quellcode (AGPL-3.0-only)</a>
						</span>}
					</>
				}
			>
				{active && (state.status === "downloaded" ? (
					<Button title="App neu starten und Update installieren" type="button" size="xs" className="cursor-pointer" data-testid="update-restart" onClick={() => window.lh?.installUpdate?.()}>Neu starten</Button>
				) : state.status === "available" ? (
					<Button title="Installationsdatei im Browser herunterladen" asChild size="xs">
						<a href={state.url} target="_blank" rel="noopener noreferrer" data-testid="update-download">Herunterladen</a>
					</Button>
				) : (
					<Button title="Nach einer neueren Version suchen" type="button" size="xs" variant="outline" className="cursor-pointer disabled:cursor-not-allowed" data-testid="update-check" disabled={busy} aria-busy={busy} onClick={check}>
						{busy && <BrailleSpinner label={state.status === "downloading" ? "Update wird heruntergeladen" : "Updates werden gesucht"} />}
						Nach Updates suchen
					</Button>
				))}
			</SettingsRow>
			{active && (
				<SettingsRow label={autoLabel} hint={state.manual ? NOTICE_HINT : AUTO_UPDATE_HINT} testid="row-auto-update">
					<Toggle checked={autoUpdate} label={autoLabel} onChange={onAutoUpdateChange} />
				</SettingsRow>
			)}
		</>
	);
}
