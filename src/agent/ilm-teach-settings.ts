export interface TeachGuidanceOptions {
	diagnosis: "active" | "situational";
	checks: "adaptive" | "off";
}

/** Presentation preferences apply to all hybrid native roles. */
export const LEARNER_PRESENTATION_GUIDANCE = "Use Swiss Standard German with proper umlauts by default. Honour the learner's explicit course language, requested brevity and reference format within their stated scope.";

/** Apply only to the native prober. */
export function composeProbeGuidance(options: Pick<TeachGuidanceOptions, "diagnosis">): string {
	const handoff = "During diagnosis, including after a document result, use a question tool to ask or call probe_done to hand off. Leave the lesson plan and instruction to the teacher.";
	return handoff + " " + (options.diagnosis === "active"
		? "At the beginning of a new lesson, use the native probe to establish the learner's starting point. Do not repeat it for a brief interruption."
		: "Situational diagnosis is selected. When the learner identifies the desired starting point or a specific gap, call probe_done immediately. Report the stated gap and mark untested knowledge as unknown. Never turn the point they want explained into an entrance test. Ask only if the answer would change where the lesson begins.");
}

/** Apply only to the native teacher. */
export function composeTeachGuidance(options: TeachGuidanceOptions): string {
	return [
		"Cover all requested original tasks and marked uncertainties, grouping related tasks under shared concepts when useful.",
		options.checks === "adaptive"
			? "Use native teaching questions at meaningful decision points. Skip routine checks. When moving to a node without a question, use plan_position once."
			: "Explain the requested idea through to its conclusion in a coherent passage. Skip unsolicited predictions and checks. Record each current node with plan_position before explaining it. Position does not establish mastery. Explicit requests for questions remain valid.",
	].join("\n");
}
