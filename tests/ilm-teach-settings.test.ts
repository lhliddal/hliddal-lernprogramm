import test from "node:test";
import assert from "node:assert/strict";
import { phaseAt3 } from "../src/core/phases.ts";
import { derivePlanStatuses } from "../src/core/contracts/plan.ts";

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
