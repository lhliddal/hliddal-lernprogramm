import fs from "node:fs";
import path from "node:path";
import { LEARNER_PRESENTATION_GUIDANCE } from "../ilm-teach-settings.ts";
import { PATHS } from "../../../config.ts";

/** Personal ILM rules stay independent of the native teaching doctrine. */
function readIlmFragment(name: string): string {
  return fs.readFileSync(path.join(PATHS.root, "src", "agent", "prompts", "ilm", name), "utf8").trim();
}

export function composeIlmSourceInstructions(): string {
  return readIlmFragment("20-quellen.md");
}

export function composeIlmInstructions(): string {
  return [LEARNER_PRESENTATION_GUIDANCE, readIlmFragment("10-lernen.md"), composeIlmSourceInstructions(), readIlmFragment("30-aufgaben.md")].join("\n\n---\n\n");
}
