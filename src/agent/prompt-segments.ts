/**
 * THE canonical prompt-segment discovery + override resolution (P2
 * reconciliation, 2026-09-19). The agent layer owns it because composition
 * lives here: composeInstructions (teacher-agent.ts) composes through
 * effectivePromptSegments, and the discovery reads THIS layer's own tree
 * (src/agent/prompts — base, shared/, per-agent fragments) — the exact
 * rules the pre-P2 loader used, now in one place.
 *
 * The architecture law pins the layout: the agent layer never imports the
 * store adapters, so the override-file READ lives here too (config-anchored
 * static file, same discipline as reading the source fragments); the
 * override-file CRUD (write/delete/list — the mutating store behind the
 * core port) stays in src/store/prompt-overrides.ts. Both sides share the
 * pure path grammar (src/core/prompt-segments.ts).
 *
 * SEGMENTS: see prompts/README.md for the role and tool boundaries.
 * Overrides for removed source segments stop composing automatically.
 *
 * OVERRIDES: override files mirror the source layout under
 * config.PROMPTS_OVERRIDE_DIR — "system-prompt.md" at the root,
 * "shared/<file>", "teacher/<file>" / "prober/<file>". File presence is NOT
 * the override: the settings SWITCH is (owner decision) — the user keeps
 * their file and flips back to the source default to compare.
 */

import fs from "node:fs";
import path from "node:path";
import { PATHS, PROMPTS_OVERRIDE_DIR } from "../../config.ts";
import { FRAGMENT_RE, isValidSegmentPath, type PromptAgent, type PromptSegmentInfo } from "../core/prompt-segments.ts";

const PROMPTS_DIR = path.join(PATHS.root, "src", "agent", "prompts");
const SAVED_SESSION_EVIDENCE_FILE = "18-saved-session-evidence.md";
export const SAVED_SESSION_EVIDENCE_SEGMENT = `shared/${SAVED_SESSION_EVIDENCE_FILE}`;

// ILM shares native segments and their override keys. Its personal instructions
// are separate from the editable teaching base and the lesson lifecycle.
export type PromptRole = PromptAgent | "ilm";
// Teacher tool instructions are reusable in ILM. Plan, assessment and
// question mechanics remain with their native roles.
const TOOL_REQUIREMENTS = new Map<string, string[]>([
	// Bounded help keeps the current problem but cannot pose or conclude.
	// Its turn-specific instructions replace the normal progression rules.
	["practice/00-base.md", ["problem", "conclude"]],
	["practice/10-doctrine.md", ["problem", "conclude"]],
	["teacher/40-jobs.md", ["research"]],
	["teacher/45-pdf.md", ["pdf"]],
	["teacher/50-demos.md", ["demo", "visual"]],
	["teacher/55-images.md", ["show_image", "visual"]],
	["shared/17-learning-evidence.md", ["list_sessions", "list_propositions"]],
	["shared/30-learner-files.md", ["find", "ls", "grep", "read"]],
]);

export function hasPromptTools(segment: string, names: ReadonlySet<string>): boolean {
	return TOOL_REQUIREMENTS.get(segment)?.every(name => names.has(name)) ?? true;
}

function usesSharedFragment(role: PromptRole, file: string): boolean {
	switch (file) {
		case "19-motivated-steps.md": return role !== "prober";
		case "20-question-tools.md":
		case "25-confidence.md": return role === "prober" || role === "teacher";
		default: return true;
	}
}

/** Absolute path for an override file (unchecked — validate first). */
function overrideFileFor(segmentPath: string): string {
	return path.join(PROMPTS_OVERRIDE_DIR, ...segmentPath.split("/"));
}

/** Read one override file, or null when absent/invalid — the composition
 *  side's reader (the store's readOverride is the same mirror layout,
 *  kept separate because the layers may not import each other). */
export function readPromptOverride(segmentPath: string): string | null {
	if (!isValidSegmentPath(segmentPath)) return null;
	try {
		return fs.readFileSync(overrideFileFor(segmentPath), "utf-8");
	} catch {
		return null;
	}
}

/** Native role instructions first, followed by the shared foundation. */
export function listSourceSegments(agent: PromptRole): Array<{ path: string; shared: boolean; file: string }> {
	const segments: Array<{ path: string; shared: boolean; file: string }> = [];
	if (agent === "teacher" || agent === "prober") {
		segments.push({ path: "system-prompt.md", shared: true, file: PATHS.teacherPrompt });
	}
	const roleDir = agent === "ilm" ? "teacher" : agent;
	const dir = path.join(PROMPTS_DIR, roleDir);
	if (fs.existsSync(dir)) {
		const fragments = fs.readdirSync(dir).filter((f) => FRAGMENT_RE.test(f)).sort();
		for (const f of fragments) {
			const key = `${roleDir}/${f}`;
			if (agent === "ilm" && !TOOL_REQUIREMENTS.has(key)) continue;
			segments.push({ path: key, shared: false, file: path.join(dir, f) });
		}
	}
	const sharedDir = path.join(PROMPTS_DIR, "shared");
	if (fs.existsSync(sharedDir)) {
		const sharedFragments = fs
			.readdirSync(sharedDir)
			.filter((f) => FRAGMENT_RE.test(f) && usesSharedFragment(agent, f))
			.sort();
		for (const f of sharedFragments) {
			segments.push({ path: `shared/${f}`, shared: true, file: path.join(sharedDir, f) });
		}
	}
	return segments;
}

/**
 * The effective segment view for one agent — every segment with its source
 * text, override text, and effective switch state. `switches` is the
 * settings record's agent.prompts map (absent key = off); enabled =
 * switch on AND the override file exists.
 */
export function effectivePromptSegments(
	agent: PromptRole,
	switches: Record<string, boolean>,
): PromptSegmentInfo[] {
	return listSourceSegments(agent).map((segment) => {
		let sourceText: string;
		try {
			sourceText = fs.readFileSync(segment.file, "utf-8");
		} catch {
			sourceText = ""; // source unreadable — the agent loader would crash anyway
		}
		const overrideText = readPromptOverride(segment.path);
		return {
			path: segment.path,
			sourceText,
			overrideText,
			enabled: switches[segment.path] === true && overrideText !== null,
			shared: segment.shared,
		};
	});
}

/** Every known segment path across both agents (route validation). */
export function allSegmentPaths(): string[] {
	const paths = new Set<string>();
	for (const agent of ["prober", "teacher", "practice"] as const) {
		for (const segment of listSourceSegments(agent)) paths.add(segment.path);
	}
	return [...paths].sort();
}
