import { getClaudeBinary } from "../agent/claude-code/binary.ts";
import { probeClaudeCodeModels } from "../agent/claude-code/catalog.ts";
import { resolveClaudeInstallation } from "../agent/claude-code/installation.ts";
import { setClaudeCodeModels } from "../agent/claude-code/provider.ts";
import type { ModelCatalogRefreshOutcome } from "../core/contracts/models.ts";
import { settingsStore } from "../store/settings.ts";

/** Fresh admission state, not a process-wide cache. Existing runs retain
 * their engines; only new chat/job/extraction/compaction admissions consult it. */
export function claudeCodeEnabled(): boolean {
	return settingsStore.readSettings()?.claudeCode?.enabled === true;
}

/** Installation/opt-in availability only, never authenticated readiness. */
export function claudeCodeAvailable(): boolean {
	return claudeCodeEnabled() && getClaudeBinary() !== null;
}

type DiscoveryOutcome = ModelCatalogRefreshOutcome | "failed";
type Discovery = { binary: string; expiresAt: number; outcome?: DiscoveryOutcome; inflight?: Promise<DiscoveryOutcome> };
const DISCOVERY_KEY = Symbol.for("lh.claude-code.catalog-discovery");
const runtime = globalThis as typeof globalThis & { [DISCOVERY_KEY]?: Discovery };

/** Probe only an opted-in installation and share the result across routes.
 * Temporary failures keep the last list for this installation. */
export async function refreshClaudeCodeCatalog(force = false): Promise<DiscoveryOutcome> {
	const binary = claudeCodeEnabled() ? getClaudeBinary() : null;
	let discovery = runtime[DISCOVERY_KEY];
	if (discovery && discovery.binary !== binary) {
		delete runtime[DISCOVERY_KEY];
		setClaudeCodeModels([]);
		discovery = undefined;
	}
	if (!binary) return "no-providers";
	const current = discovery ??= { binary, expiresAt: 0 };
	runtime[DISCOVERY_KEY] = current;
	if (current.inflight) return current.inflight;
	if (!force && current.outcome && Date.now() < current.expiresAt) {
		return current.outcome === "updated" ? "unchanged" : current.outcome;
	}
	const signal = AbortSignal.timeout(5_000);
	current.inflight = (async (): Promise<DiscoveryOutcome> => {
		try {
			const installation = await resolveClaudeInstallation(undefined, undefined, signal);
			if (installation.status.state !== "meets-minimum" || !installation.binary) return "failed";
			const offers = await probeClaudeCodeModels(installation.binary, signal);
			signal.throwIfAborted();
			if (runtime[DISCOVERY_KEY] !== current || !claudeCodeEnabled() || getClaudeBinary() !== binary) return "no-providers";
			if (!offers.length) return "failed";
			return setClaudeCodeModels(offers) ? "updated" : "unchanged";
		} catch { return "failed"; }
	})().then(outcome => {
		current.outcome = outcome;
		current.expiresAt = Date.now() + (outcome === "failed" ? 15_000 : 5 * 60_000);
		return outcome;
	}).finally(() => { delete current.inflight; });
	return current.inflight;
}
