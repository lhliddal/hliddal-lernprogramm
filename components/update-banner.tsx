"use client";

/**
 * The auto-update banner (Wave C, owner 2026-10-10: silent download +
 * restart-banner UX). The shell pushes "lh:update-status" once a staged
 * update exists (electron/main.cjs update-downloaded). Snapshot retrieval
 * also covers a late load. The card offers Restart alongside Settings.
 * Browser builds have no window.lh and never see a push: renders null.
 *
 * Dismissing hides this version for the mounted window only; the update
 * still installs on quit (autoInstallOnAppQuit) or via Settings.
 *
 * Published local-only builds install manually. They get a download link,
 * and dismissing pauses automatic notices in the shell for a week.
 */

import { useState } from "react";
import { XIcon } from "lucide-react";
import { useUpdateState } from "@/components/settings/update-settings.tsx";

export default function UpdateBanner() {
	const { state: ready } = useUpdateState();
	const [dismissedVersion, setDismissedVersion] = useState<string | null>();
	if ((ready?.status !== "downloaded" && ready?.status !== "available") || ready.version === dismissedVersion) return null;
	const manual = ready.status === "available";
	const dismiss = () => {
		setDismissedVersion(ready.version);
		if (manual) window.lh?.snoozeUpdate?.();
	};
	return (
		<div
			data-testid="update-banner"
			// The bottom corner belongs to the composer and its send button.
			className={`fixed right-4 z-50 flex items-center gap-3 rounded-lg border border-border bg-popover px-4 py-3 shadow-lg ${manual ? "top-14 max-w-sm flex-wrap justify-end" : "bottom-4"}`}
		>
			<div className="text-sm">
				<span className="font-medium">Hliddal Lernprogramm {ready.version ?? "update"} ist {manual ? "verfügbar" : "bereit"}</span>
				<span className="text-muted-foreground">{manual
					? " – herunterladen, App schliessen und installieren."
					: " – starte die App neu, um das Update abzuschliessen."}</span>
			</div>
			{manual ? <a title="Installationsdatei im Browser herunterladen"
				href={ready.url}
				target="_blank"
				rel="noopener noreferrer"
				className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium transition-colors hover:bg-accent/80"
			>
				Herunterladen
			</a> : <button title="App neu starten, um das Update zu installieren"
				type="button"
				onClick={() => window.lh?.installUpdate?.()}
				className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium transition-colors hover:bg-accent/80"
			>
				Neu starten
			</button>}
			<button title={manual ? "Eine Woche lang nicht mehr melden" : "Benachrichtigung ausblenden"}
				type="button"
				aria-label={manual ? undefined : "Update-Hinweis schliessen"}
				onClick={dismiss}
				className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				{manual ? <span className="text-sm">Später</span> : <XIcon className="size-4" aria-hidden="true" />}
			</button>
		</div>
	);
}
