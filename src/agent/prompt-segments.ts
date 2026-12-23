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

export type PromptRole = PromptAgent | "ilm";

// Fragments default to their own role, or all roles in shared/. Keep
// cross-role use and tool dependencies under the original override key.
const explanations = ["teacher", "practice", "ilm"] as const;
const allRoles = [...explanations, "prober"] as const;
const SEGMENTS: Record<string, { roles?: readonly PromptRole[]; tools?: string[] }> = {
	"teacher/05-method.md": { roles: explanations },
	"teacher/40-jobs.md": { roles: ["teacher", "ilm"], tools: ["research"] },
	"teacher/45-pdf.md": { roles: allRoles, tools: ["pdf"] },
	"teacher/50-demos.md": { roles: allRoles, tools: ["demo", "visual"] },
	"teacher/55-images.md": { roles: explanations, tools: ["show_image", "visual"] },
	// Bounded help keeps the open problem without the progression rules.
	"practice/00-base.md": { tools: ["problem", "conclude"] },
	"practice/10-doctrine.md": { tools: ["problem", "conclude"] },
	"shared/17-learning-evidence.md": { tools: ["list_sessions", "list_propositions"] },
	"shared/19-motivated-steps.md": { roles: explanations },
	"shared/20-question-tools.md": { roles: ["prober", "teacher"] },
	"shared/25-confidence.md": { roles: ["prober", "teacher"] },
	"shared/30-learner-files.md": { tools: ["find", "ls", "grep", "read"] },
};

export function promptSegmentText(segment: PromptSegmentInfo, names?: ReadonlySet<string>): string {
	const required = SEGMENTS[segment.path]?.tools;
	if (!names || !required || required.every(name => names.has(name))) {
		return (segment.enabled ? segment.overrideText! : segment.sourceText).trim();
	}
	// A combined override can mention both tools. With one available, use
	// only its native subsection and the shared delivery instructions.
	if (segment.path === "teacher/50-demos.md" && (names.has("visual") || names.has("demo"))) {
		const tool = names.has("demo") ? "demo" : "visual";
		return segment.sourceText.split(/(?=^### )/m)
			.filter(section => section.startsWith("### `" + tool + "`") || section.startsWith("### The async discipline"))
			.join("").trim();
	}
	if (segment.path === "teacher/55-images.md" && names.has("show_image")) {
		return segment.sourceText.split("\n").find(line => line.startsWith("- `show_image`")) ?? "";
	}
	return "";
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
	const segments = [{ path: "system-prompt.md", shared: true, file: PATHS.teacherPrompt }];
	const folders = agent === "practice" || agent === "prober" ? [agent, "teacher", "shared"] : ["teacher", "shared"];
	for (const folder of folders) {
		const dir = path.join(PROMPTS_DIR, folder);
		if (!fs.existsSync(dir)) continue;
		for (const file of fs.readdirSync(dir).filter(name => FRAGMENT_RE.test(name)).sort()) {
			const key = `${folder}/${file}`;
			const roles = SEGMENTS[key]?.roles;
			if (roles ? !roles.includes(agent) : folder !== "shared" && folder !== agent) continue;
			segments.push({ path: key, shared: folder === "shared" || !!roles, file: path.join(dir, file) });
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
