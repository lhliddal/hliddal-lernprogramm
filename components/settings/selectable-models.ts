import type { ModelCatalogEntry } from "@/src/core";
import { CLAUDE_CODE_MODEL_ALIASES, CLAUDE_CODE_PROVIDER, CUSTOM_PROVIDER } from "@/src/core";

export const COPILOT_PROVIDER = "github-copilot-subscription";
const COPILOT_AUTO = "auto";

/** Splits «gpt-5.6-luna» into the line «gpt-luna» and version 5.6. Sizes
 *  («27b») and ids without a version stay a line of their own. Versions
 *  compare as decimals: Grok 4.20 is older than Grok 4.7. */
function modelLine(id: string): { line: string; version: number | undefined } {
	const name = id.toLowerCase().replace(/-preview(?=$|[-:])/, "");
	const match = /(?<=[a-z-])(\d{1,2})(?:[.-](\d{1,2}))?(?=$|[-:])/.exec(name);
	if (!match) return { line: name, version: undefined };
	const before = name.slice(0, match.index).replace(/-v?$/, "");
	const after = name.slice(match.index + match[0].length).replace(/-\d{4,8}(?=$|[-:])/, "");
	return { line: before + after, version: Number(`${match[1]}.${match[2] ?? 0}`) };
}

/** What the model menus list before a search: Copilot only as Auto, every other provider
 *  only with the newest version of each model line. Claude Code's family
 *  aliases already name their current version, so older IDs stay in search.
 *  The catalog itself stays
 *  complete, so existing sessions keep their model and the menu search
 *  still finds everything left out here. The selected model and
 *  models of a custom endpoint always stay visible. */
export function selectableModels(models: ModelCatalogEntry[], isSelected: (model: ModelCatalogEntry) => boolean): ModelCatalogEntry[] {
	const copilotAuto = models.some((m) => m.provider === COPILOT_PROVIDER && m.id === COPILOT_AUTO);
	const claudeAliases = CLAUDE_CODE_MODEL_ALIASES.filter(({ id }) => models.some(m => m.provider === CLAUDE_CODE_PROVIDER && m.id === id));
	const newest = new Map<string, { id: string; version: number }>();
	const keyOf = (m: ModelCatalogEntry, line: string) => `${m.provider}/${line}`;
	for (const m of models) {
		const { line, version } = modelLine(m.id);
		if (version === undefined) continue;
		const best = newest.get(keyOf(m, line));
		// Same version twice is an alias and its dated snapshot: keep the alias.
		if (!best || version > best.version || (version === best.version && m.id.length < best.id.length)) newest.set(keyOf(m, line), { id: m.id, version });
	}
	return models.filter((m) => {
		if (m.provider === CUSTOM_PROVIDER.id || isSelected(m)) return true;
		if (copilotAuto && m.provider === COPILOT_PROVIDER) return m.id === COPILOT_AUTO;
		if (m.provider === CLAUDE_CODE_PROVIDER && claudeAliases.some(({ id }) => m.id.startsWith(`claude-${id}-`))) return false;
		const { line, version } = modelLine(m.id);
		return version === undefined || newest.get(keyOf(m, line))?.id === m.id;
	});
}
