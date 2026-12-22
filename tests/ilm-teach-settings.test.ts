import test from "node:test";
import assert from "node:assert/strict";
import { composeProbeGuidance, composeTeachGuidance } from "../src/agent/ilm-teach-settings.ts";
import { phaseAt3 } from "../src/core/phases.ts";
import { derivePlanStatuses } from "../src/core/contracts/plan.ts";

test("teaching preferences independently control diagnosis and checks", () => {
	for (const diagnosis of ["active", "situational"] as const) {
		for (const checks of ["adaptive", "off"] as const) {
			const text = composeTeachGuidance({ diagnosis, checks });
			assert.match(composeProbeGuidance({ diagnosis }), diagnosis === "active" ? /native probe/ : /available context/);
			assert.doesNotMatch(text, /native probe|probe_done/);
			assert.match(text, checks === "off" ? /plan_position/ : /meaningful decision points/);
		}
	}
});

test("successful position marks teaching without a quiz", () => {
	const messages = [
		{ parts: [{ type: "tool-probe_done", state: "output-available", output: { ok: true } }] },
		{ parts: [{ type: "tool-plan_position", state: "output-available", input: { nodeId: "a" }, output: { ok: true } }] },
	];
	assert.equal(phaseAt3(messages), "teach");
	const tree = { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 };
	assert.equal(derivePlanStatuses(tree, messages[1]!.parts.length ? [messages[1]!] : []).current, "a");
	assert.equal(phaseAt3([messages[0]!, { parts: [{ type: "tool-plan_position", state: "output-available", input: { nodeId: "a" }, output: { ok: false } }] }]), "plan");
});
