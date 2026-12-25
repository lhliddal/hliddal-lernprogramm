import React from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { renderWithInteractionLayers as renderToStaticMarkup } from "./interaction-layer-render.tsx";
import { subscriptionLabel, subscriptionLabels, isSubscriptionModel, type TurnUsage, sumSteps } from "../src/core/index.ts";
import { sessionCost, callCost, turnCost, jobCost } from "../src/server/pricing.ts";
import { graphCostSummary, type CostSummaryInput } from "../src/core/cost-summary.ts";
import { planCostLabel } from "../components/usage-format.ts";
import { StatsBar } from "../components/stats-bar.tsx";
import { ModelMenuList } from "../components/settings/model-menu.tsx";
import { toModelDto } from "../src/server/model-catalog.ts";
import { piModels } from "../src/agent/models.ts";
import { CLAUDE_CODE_MODELS } from "../src/agent/claude-code/provider.ts";
import { accumulateJobUsage } from "../src/core/contracts/jobs.ts";

(globalThis as Record<string, unknown>).React = React;

const step = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: undefined, cacheWriteTokens: undefined, reasoningTokens: undefined };
const turn = (model: string, id: string): TurnUsage => ({ id, messageId: id, at: "2026-10-24T00:00:00Z", model, steps: [step] });

test("only explicit subscription route IDs count as subscription use; names stay compact and unique", () => {
	assert.equal(subscriptionLabel("chatgpt:gpt-5"), "ChatGPT");
	assert.equal(subscriptionLabel("github-copilot-subscription:fixture"), "GitHub Copilot");
	assert.equal(subscriptionLabel("xai-subscription:grok"), "Grok");
	for (const model of ["openai:gpt-5", "xai:grok", "github-copilot:fixture", "meta:muse", "radius:any", "kimi-coding:any"]) assert(!isSubscriptionModel(model));
	assert.deepEqual(subscriptionLabels(["chatgpt:a", "xai-subscription:b", "chatgpt:c", "github-copilot-subscription:d"]), ["ChatGPT", "Grok", "GitHub Copilot"]);
	assert.equal(planCostLabel(0.12, ["Grok"], (n) => `$${n.toFixed(2)}`), "$0.12 + Grok");
	assert.equal(planCostLabel(0.67, ["ChatGPT"], (n) => `$${n.toFixed(2)}`), "$0.67 + ChatGPT");
	assert.equal(planCostLabel(null, ["ChatGPT", "GitHub Copilot", "Grok"]), "ChatGPT + GitHub Copilot + Grok");
});
test("mixed session pricing sums only API dollars and retains all subscription providers, not unpriced errors", () => {
	const turns = [turn("github-copilot-subscription:gpt-5", "copilot"), turn("xai-subscription:grok", "grok"), turn("chatgpt:gpt-5", "chatgpt"), turn("openai:gpt-5", "api")];
	const pricing = sessionCost({ turns }); assert.equal(pricing.subscription, 3); assert.equal(pricing.unpriced, 0); assert.equal(pricing.cost, callCost(step, "openai:gpt-5"));
	assert.deepEqual(pricing.subscriptionProviders, ["GitHub Copilot", "Grok", "ChatGPT"]);
	const html = renderToStaticMarkup(<StatsBar turns={turns} pricing={pricing} />);
	assert.match(html, /\$[\d.]+ \+ GitHub Copilot \+ Grok \+ ChatGPT/); assert(!html.includes(" API +")); assert(!html.includes("ChatGPT plan"));
});
test("graph stage/recent aggregates retain distinct subscription providers without inventing dollars", () => {
	const summary = graphCostSummary({ chats: [{ title: "Fixture", extractions: [{ startedAt: 1, at: "2026-10-24T00:00:00Z", durationMs: 1, stages: { extractor: { model: "github-copilot-subscription:gpt-5", steps: [step] }, auditor: { model: "xai-subscription:grok", steps: [step] } } }] }], sources: [] }, callCost);
	assert.equal(summary.totalDollars, 0); assert.equal(summary.unpricedRuns, 0); assert.equal(summary.runs[0]!.dollars, null);
	assert.deepEqual(summary.subscriptionProviders, ["GitHub Copilot", "Grok"]); assert.deepEqual(summary.runs[0]!.subscriptionProviders, ["GitHub Copilot", "Grok"]);
});
test("model menu distinguishes subscription connection and shows provider label rather than API prices", () => {
	const native = piModels().getModels("xai")[0]!;
	const html = renderToStaticMarkup(<ModelMenuList models={[toModelDto({ ...native, provider: "xai-subscription" })]} effectiveId={undefined} onPick={() => {}} />);
	assert(html.includes("Grok (Abo)")); assert(html.includes(">Grok</span>")); assert(!html.includes("USD pro Million")); assert(!html.includes("$0"));
});

const summaryFor = (input: CostSummaryInput) => graphCostSummary(input, callCost);

const chatgptTurn = (model: string, steps = [step]): TurnUsage => ({ id: "scratch-turn", messageId: "scratch-message", at: "2026-10-19T00:00:00Z", model, steps });

test("subscription usage is neither API dollars nor an unpriced-model mistake, including empty/partial usage", () => {
	const plan = chatgptTurn("chatgpt:gpt-5");
	assert.equal(callCost(step, plan.model), null);
	assert.equal(turnCost(chatgptTurn(plan.model, [])), null);
	assert.equal(jobCost({ usage: { model: plan.model, ...step, steps: 1 } }), null);
	assert.deepEqual(sessionCost({ turns: [plan, chatgptTurn(plan.model, [])] }), { cost: 0, unpriced: 0, subscription: 2, subscriptionProviders: ["ChatGPT"], turnCosts: { "scratch-turn": null } });
	const api = chatgptTurn("openai:gpt-5");
	const mixed = sessionCost({ turns: [plan, api, chatgptTurn("unknown:missing")] });
	assert.equal(mixed.cost, turnCost(api)); assert.equal(mixed.unpriced, 1); assert.equal(mixed.subscription, 1);
	assert.equal(planCostLabel(null, true), "ChatGPT");
	assert.match(planCostLabel(mixed.cost, true), /\$[\d.]+ \+ ChatGPT$/);
});

test("graph extraction and audit preserve subscription identity separately from priced and unknown stages", () => {
	const base = { startedAt: 1, at: "2026-10-19T00:00:00Z", durationMs: 1, stages: { extractor: { model: "chatgpt:gpt-5", steps: [step] }, auditor: { model: "chatgpt:gpt-5", steps: [] } } };
	const plan = summaryFor({ chats: [{ title: "Scratch", extractions: [base] }], sources: [] });
	assert.equal(plan.unpricedRuns, 0); assert.equal(plan.subscriptionRuns, 2);
	assert.equal(plan.stages.extraction.unpricedRuns, 0); assert.equal(plan.stages.audit.unpricedRuns, 0);
	assert.equal(plan.runs[0]!.dollars, null);
	const mixed = summaryFor({ chats: [{ title: "Scratch", extractions: [{ ...base, stages: { ...base.stages, auditor: { model: "openai:gpt-5", steps: [step] } } }] }], sources: [] });
	assert.equal(mixed.subscriptionRuns, 1);
	assert.equal(mixed.totalDollars, callCost(step, "openai:gpt-5"));
	assert.equal(mixed.runs[0]!.subscriptionRuns, 1);
	assert.equal(mixed.unpricedRuns, 0);
	for (const reverse of [false, true]) {
		const stages = [{ model: "chatgpt:gpt-5", steps: [step] }, { model: "unknown:not-priced", steps: [step] }];
		if (reverse) stages.reverse();
		const unknown = summaryFor({ chats: [{ title: "Scratch", extractions: [{ ...base, stages: { extractor: stages[0]!, auditor: stages[1]! } }] }], sources: [] });
		assert.equal(unknown.unpricedRuns, 1); assert.equal(unknown.runs[0]!.dollars, null); assert.equal(unknown.subscriptionRuns, 1);
		assert.equal(unknown.stages.extraction.unpricedRuns + unknown.stages.audit.unpricedRuns, 1);
	}
	const zero = summaryFor({ chats: [{ title: "Scratch", extractions: [{ ...base, stages: { ...base.stages, auditor: { model: "openai:gpt-5", steps: [{ ...step, inputTokens: 0, outputTokens: 0 }] } } }] }], sources: [] });
	assert.equal(zero.runs[0]!.dollars, 0); assert.equal(zero.unpricedRuns, 0); assert.equal(zero.subscriptionRuns, 1);
	const capped = summaryFor({ recentCap: 0, chats: [{ title: "Scratch", extractions: [{ ...base, stages: { ...base.stages, auditor: { model: "unknown:model", steps: [step] } } }] }], sources: [] });
	assert.equal(capped.runs.length, 0); assert.equal(capped.unpricedRuns, 1);
});

const cliStep = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 0, reasoningTokens: undefined };
for (const model of CLAUDE_CODE_MODELS) test(`${model.id}: token usage is retained but dollars are unpriced, not free or subscription use`, () => {
	const id = `${model.provider}:${model.id}`;
	const turn: TurnUsage = { id: "cli-turn", messageId: "cli-message", at: "2026-10-28T00:00:00Z", model: id, steps: [cliStep] };
	assert(!isSubscriptionModel(id));
	assert.equal(callCost(cliStep, id), null);
	const pricing = sessionCost({ turns: [turn] });
	assert.equal(pricing.unpriced, 1); assert.equal(pricing.subscription, undefined);
	assert.equal(pricing.turnCosts[turn.id], null);
	assert.deepEqual(sumSteps(turn.steps), { ...cliStep, cacheWrite1hTokens: undefined, reasoningTokens: undefined });
	assert.equal(jobCost({ usage: accumulateJobUsage(undefined, id, cliStep) }), null);
	const html = renderToStaticMarkup(<StatsBar turns={[turn]} pricing={pricing} />);
	assert(!html.includes("$0"));
	assert.match(html, /data-testid="stats-cost">CLI<\/span>/);
	const summary = graphCostSummary({ chats: [{ title: "CLI fixture", extractions: [{ startedAt: 1, at: turn.at, durationMs: 1,
		stages: { extractor: { model: id, steps: [cliStep] }, auditor: { model: id, steps: [cliStep] } },
	}] }], sources: [] }, callCost);
	assert.equal(summary.unpricedRuns, 1); assert.equal(summary.subscriptionRuns, undefined);
	assert.equal(summary.runs[0]!.dollars, null);
});

test("mixed session totals retain known API dollars and subscription labels alongside CLI billing", () => {
	const cli: TurnUsage = { id: "cli", messageId: "cli", at: "2026-10-28T00:00:00Z", model: "claude-code:sonnet", steps: [cliStep] };
	const api = { ...cli, id: "api", messageId: "api", model: "openai:fixture" };
	const pricing = { cost: 0.12, unpriced: 1, turnCosts: { cli: null, api: 0.12 } };
	const html = renderToStaticMarkup(<StatsBar turns={[api, cli]} pricing={pricing} />);
	assert.match(html, /data-testid="stats-cost">\$0\.1200 \+ CLI<\/span>/);
	const subscription = { ...cli, id: "plan", messageId: "plan", model: "chatgpt:fixture" };
	const mixed = renderToStaticMarkup(<StatsBar turns={[api, cli, subscription]} pricing={{ ...pricing, subscription: 1, subscriptionProviders: ["ChatGPT"] }} />);
	assert.match(mixed, /data-testid="stats-cost">\$0\.1200 \+ ChatGPT \+ CLI<\/span>/);
	assert.equal(callCost(cliStep, cli.model), null, "CLI stays unpriced in accounting");
});

test("model-catalog API and menus never advertise the CLI adapter's placeholder zero rates", () => {
	const models = CLAUDE_CODE_MODELS.map(toModelDto);
	assert(models.every((model) => model.cost === null));
	const html = renderToStaticMarkup(<ModelMenuList models={models} effectiveId={undefined} onPick={() => {}} />);
	assert.equal((html.match(/>Abrechnung über CLI<\/span>/g) ?? []).length, 4);
	assert.match(html, /schätzt diese Kosten nicht/);
	assert(!html.includes("$0")); assert(!html.includes("USD pro Million")); assert(!html.includes("(subscription)"));
});
