import { test } from "node:test";
import assert from "node:assert/strict";
import { Type } from "typebox";
import { preparePluginProblemType, createPluginProblemParameters, validatePluginProblemInput, validatePluginProblemSubmission, readPluginProblemSnapshot, pluginProblemForCall } from "../src/core/plugin-problems.ts";
import { validatePluginSchema } from "../src/core/plugin-validation.ts";
import { activeProblemOf, activeProblemOccurrenceOf, modelSolutionForConclude, pendingProblemDismissalOf, needsContinuation, type LhMessage } from "../src/core/native-messages.ts";

const definition = () => preparePluginProblemType({ id: "code", label: "Coding problem", contractVersion: 1,
  tool: { toolName: "coding_problem", description: "Pose a coding practice problem." },
  problemSchema: Type.Object({ starter: Type.String() }), submissionSchema: Type.String(),
});
const input = { statement: "Write a function.", mode: "composition", modelSolution: "function f() { return 1; }", payload: { starter: "function f() {}" } };
const snapshot = () => ({ protocolVersion: 1 as const, problemId: "problem-one", pluginId: "coding", typeId: "code", label: "Coding problem", contractVersion: 1,
  input, problemSchema: definition().problemSchema, submissionSchema: definition().submissionSchema, requiresSubmissionRefinement: false, requiresProcessing: false });

test("plugin problems keep native common fields and independently validate their payload", () => {
  const d = definition(), schema = validatePluginSchema(createPluginProblemParameters(d));
  assert.equal(schema.Check(input), true);
  for (const bad of [{ ...input, modelSolution: undefined }, { ...input, mode: "code" }, { ...input, payload: { starter: 1 } }, { ...input, target: [1] }, { ...input, extra: true }]) assert.equal(schema.Check(bad), false);
  const accepted = validatePluginProblemInput(d, { chatId: "chat", input });
  assert.equal(accepted.ok, true);
  if (accepted.ok) { assert.notEqual(accepted.value, input); assert.ok(Object.isFrozen(accepted.value.payload)); }
});

test("problem definitions freeze schemas, validate tool identities and reject async refinements", () => {
  const d = definition(); assert.ok(Object.isFrozen(d)); assert.ok(Object.isFrozen(d.problemSchema));
  assert.throws(() => preparePluginProblemType({ ...d, tool: { toolName: "bad.name", description: "D" } }));
  assert.throws(() => preparePluginProblemType({ ...d, validateSubmission: (async () => undefined) as never }));
  assert.throws(() => preparePluginProblemType({ ...d, contractVersion: 0 }));
});

test("saved problem contracts preserve finite JSON and freeze per-submission requirements", () => {
  const saved = readPluginProblemSnapshot(snapshot()); assert.ok(saved); assert.ok(Object.isFrozen(saved.input));
  assert.equal(readPluginProblemSnapshot({ ...snapshot(), protocolVersion: 2 }), null);
  assert.equal(readPluginProblemSnapshot({ ...snapshot(), input: { ...input, modelSolution: undefined } }), null);
  const exact = "  function f() {}\n\n";
  assert.deepEqual(validatePluginProblemSubmission(saved, { chatId: "chat", submission: exact }), { ok: true, value: exact });
  const boolean = readPluginProblemSnapshot({ ...snapshot(), submissionSchema: Type.Union([Type.Boolean(), Type.Null()]) })!;
  for (const value of [false, null]) assert.deepEqual(validatePluginProblemSubmission(boolean, { chatId: "chat", submission: value }), { ok: true, value });
  assert.equal(validatePluginProblemSubmission(saved, { chatId: "chat", submission: Infinity }).ok, false);
});

test("required submission refinements cannot be bypassed or retroactively added", () => {
  const d = preparePluginProblemType({ ...definition(), validateSubmission: ({ submission }) => submission === "allowed" ? undefined : ["Rejected"] });
  const saved = readPluginProblemSnapshot({ ...snapshot(), requiresSubmissionRefinement: true })!;
  assert.equal(validatePluginProblemSubmission(saved, { chatId: "chat", submission: "allowed" }).ok, false);
  assert.equal(validatePluginProblemSubmission(saved, { chatId: "chat", submission: "allowed" }, d).ok, true);
  assert.equal(validatePluginProblemSubmission(saved, { chatId: "chat", submission: "other" }, d).ok, false);
  assert.equal(validatePluginProblemSubmission(readPluginProblemSnapshot(snapshot())!, { chatId: "chat", submission: "other" }, d).ok, true);
});

const activeSnapshot = { ...snapshot(), problemId: "p-one", requiresProcessing: true };
function pose(id = "call-p", error = false): LhMessage[] {
  return [ { id: "assistant-" + id, role: "assistant", content: [{ type: "toolCall", id, name: "coding_problem", arguments: input }] },
    { id: "result-" + id, role: "toolResult", toolCallId: id, toolName: "coding_problem", content: [{ type: "text", text: "Problem posed" }], isError: error, details: { pluginProblem: activeSnapshot } } ] as unknown as LhMessage[];
}
const conclude = [ { id: "assistant-end", role: "assistant", content: [{ type: "toolCall", id: "call-end", name: "conclude", arguments: { outcome: "solved" } }] },
  { id: "result-end", role: "toolResult", toolCallId: "call-end", toolName: "conclude", content: [], isError: false } ] as unknown as LhMessage[];

test("acknowledged plugin poses share active state, exact occurrence and no-phantom-continuation semantics", () => {
  const messages = pose(), active = activeProblemOf(messages);
  assert.equal(active?.toolCallId, "call-p"); assert.deepEqual(active?.input, input);
  assert.equal(active?.pluginProblem?.problemId, "p-one");
  assert.deepEqual(activeProblemOccurrenceOf(messages), { messageId: "assistant-call-p", contentIndex: 0, toolCallId: "call-p", toolName: "coding_problem" });
  assert.equal(needsContinuation(messages), false);
  assert.equal(activeProblemOf(messages.slice(0,1)), null);
  assert.equal(activeProblemOf(pose("refused", true)), null);
});

test("native conclude closes a plugin problem and reveals its original committed solution", () => {
  const messages = [...pose(), ...conclude];
  assert.equal(activeProblemOf(messages), null);
  assert.equal(modelSolutionForConclude(messages, "call-end"), input.modelSolution);
});

test("a conclude reveal cannot join to a later pose in the same assistant batch", () => {
  const nextInput = { ...input, modelSolution: "Next problem's solution" };
  const batch = [{ id: "batch", role: "assistant", content: [
    { type: "toolCall", id: "call-end", name: "conclude", arguments: { outcome: "solved" } },
    { type: "toolCall", id: "next", name: "coding_problem", arguments: nextInput },
  ] }, conclude[1], { id: "next-ack", role: "toolResult", toolCallId: "next", toolName: "coding_problem", content: [], isError: false,
    details: { pluginProblem: { ...activeSnapshot, problemId: "next-problem", input: nextInput } } }] as unknown as LhMessage[];
  const messages = [...pose(), ...batch];
  assert.equal(modelSolutionForConclude(messages, "call-end"), input.modelSolution);
  assert.equal(activeProblemOf(messages)?.pluginProblem?.problemId, "next-problem");
});

test("plugin poses supersede dismissed-problem markers without depending on a live registry", () => {
  const marker = { id: "dismissed", role: "custom", customType: "problem-dismissed", content: "", details: { problemCallId: "old" }, timestamp: 0 } as LhMessage;
  assert.equal(pendingProblemDismissalOf([marker]), "old");
  assert.equal(pendingProblemDismissalOf([marker, ...pose()]), null);
  assert.equal(activeProblemOf([...pose(), marker]), null);
});

test("pose details cannot bind to another call occurrence or an old repeated call id", () => {
  const messages = pose(), occurrence = { messageId: "assistant-call-p", contentIndex: 0, toolCallId: "call-p", toolName: "coding_problem" };
  assert.ok(pluginProblemForCall(messages, occurrence));
  assert.equal(pluginProblemForCall(messages, { ...occurrence, toolName: "other" }), null);
  const newer = { id: "new-assistant", role: "assistant", content: [{ type: "toolCall", id: "call-p", name: "coding_problem", arguments: input }] } as unknown as LhMessage;
  assert.equal(pluginProblemForCall([...messages, newer], { ...occurrence, messageId: "new-assistant" }), null);
});
