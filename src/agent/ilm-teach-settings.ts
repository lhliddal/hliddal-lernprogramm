export interface TeachGuidanceOptions {
	diagnosis: "active" | "situational";
	checks: "adaptive" | "off";
}

/** Presentation preferences apply to all hybrid native roles. */
export const LEARNER_PRESENTATION_GUIDANCE = "Use Swiss Standard German with proper umlauts by default. Honour the learner's explicit course language, requested brevity and reference format within their stated scope. Keep source quotations accurate.";

/** Apply only to the native prober. */
export function composeProbeGuidance(options: Pick<TeachGuidanceOptions, "diagnosis">): string {
	return options.diagnosis === "active"
		? "At the beginning of a new lesson, use the native probe to establish the learner's starting point. Do not repeat it for a brief interruption."
		: "Use the learner's stated reasoning and available context for the starting point. Ask a diagnostic question only if an uncertainty would materially change the lesson. If no question is needed, call probe_done immediately with the evidence actually available, marking unknowns as unknown. Do not invent a learner response.";
}

/** Apply only to the native teacher. */
export function composeTeachGuidance(options: TeachGuidanceOptions): string {
	return [
		"The learner's explicit scope defines the goal of the native minimal plan. Cover all requested original tasks and marked uncertainties, grouping related tasks under shared concepts when useful. Apply the original tasks at the relevant point. Do not create a node for every task or infer mastery from a correction.",
		"Use the native method to connect intuition, derivation and application at the learner's level. Choose the step size and detail that make the reasoning clear. Preserve the plan's ability to adapt to demonstrated understanding.",
		options.checks === "adaptive"
			? "Use native teaching questions at meaningful decision points. Skip routine checks when they add little. Resolve predictions and correct misunderstandings when questions are used."
			: "Teach in coherent explanations without unsolicited predictions or checks. Record each current node with plan_position before explaining it. Position does not establish mastery. Explicit requests for questions remain valid.",
	].join("\n");
}

/** Applied to a bounded help request on an active native practice problem. */
export function composePracticeHelpGuidance(scope: "entry" | "hint" | "correct" = "hint"): string {
	if (scope === "entry") return "The learner asks where to start. Give the first useful step only. Keep the problem open; do not call conclude, pose another problem, or reveal the private modelSolution.";
	if (scope === "correct") return [
		"The learner requests a full assessment of the visible attempt. Explain all relevant errors, their causes and consequences, and valid alternative reasoning. Distinguish uncertainty from a slip.",
		"Assess only the work shown. Do not supply an unattempted solution. Keep the problem open and do not call conclude or pose another problem.",
	].join("\n");
	return [
		"The learner requests a bounded hint or TWF on the active problem. Check the entire visible attempt against the committed solution internally.",
		"Briefly confirm a sound approach. For an error, point to the relevant cause and any independent obstacle without giving the corrected derivation or numerical answer.",
		"For TWF or a correctness check, if the learner has correctly solved the requested part symbolically, substitute available values with units, convert and evaluate now. Do not do this for intermediate steps or explicit hints-only or no-calculation requests.",
		"Keep the problem open. Do not call conclude, pose another problem, or disclose the private modelSolution. Accept valid alternative approaches.",
	].join("\n");
}
