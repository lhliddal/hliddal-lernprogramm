import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { renderToString } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { Chat } from "../components/chat.tsx";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";
import { ANTIGRAVITY_TOOL_REQUEST_UNANSWERED } from "../src/core/contracts/antigravity.ts";
import { messageAnchorId } from "../src/core/session-navigation.ts";
import { newAnswerResult, type LhMessage } from "../src/core/native-messages.ts";
import type { HybridSettings } from "../src/core/contracts/chat.ts";
import { newCompactionMarker } from "../src/core/compaction.ts";
import { buildAbortSteer, buildJobFailureSteer, buildProbeHandoffSteer, buildSubagentSteer, type JobRecord, type PdfAccess } from "../src/core/contracts/jobs.ts";
import { sumPoints, SUM_POINTS_TOOL, type PointsInput } from "../src/core/points.ts";

// `next dev` server-renders every chat page with React's development build,
// which seals each useRef object (Object.seal). A property assigned to a ref
// afterwards throws "object is not extensible" and the page returns 500.
// Production builds skip the seal, so only dev broke. This renders the chat
// the same way, inside the providers app/layout.tsx and AppShell give it.
function renderChat(messages: LhMessage[], initialJobs: JobRecord[] = [], initialHybrid?: HybridSettings) {
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	return renderToString(
			<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/chat/chat_dev_render">
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
						<SidebarProvider>
							<ActivityProvider>
								<InteractionLayersProvider>
									<SettingsDialogProvider>
										<Chat chatId="chat_dev_render" title="Dev render" kind="teach" initialMessages={messages} initialJobs={initialJobs} initialHybrid={initialHybrid} initialConfigured={false} />
									</SettingsDialogProvider>
								</InteractionLayersProvider>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			</PathnameContext.Provider>
			</AppRouterContext.Provider>,
	);
}

type Assistant = Extract<LhMessage, { role: "assistant" }>;
const assistant = (id: string, content: Assistant["content"], stopReason: Assistant["stopReason"] = "stop"): Assistant => ({
	id, role: "assistant", content, api: "openai-completions", provider: "openai", model: "fixture", stopReason, timestamp: 2,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
});
const prose = (id: string, text: string) => assistant(id, [{ type: "text", text }]);
const toolStep = (toolName: string): LhMessage[] => [
	assistant(toolName, [{ type: "toolCall", id: `call-${toolName}`, name: toolName, arguments: {} }], "toolUse"),
	{ id: `result-${toolName}`, role: "toolResult", toolName, toolCallId: `call-${toolName}`, content: [{ type: "text", text: "Fixture result" }], details: null, isError: false, timestamp: 3 },
];
const stepsInOrder = (html: string) => [...html.matchAll(/data-testid="(transcript-prose-rule|user-message|phase-divider-plan|phase-divider-teach|compaction-cut-divider|compaction-divider|answered-card|research-complete-badge)"|data-tool="([^"]+)"|fixture prose (?:before|after)|ÜBERLEGUNGEN DER KI/g)].map(match => match[1] ?? match[2] ?? match[0]);

const researchJob: JobRecord = {
	id: "job-research", kind: "research", chatId: "chat_dev_render", toolCallId: "call-research", status: "running",
	activity: "checking sources", createdAt: "2026-12-17T00:00:00.000Z", updatedAt: "2026-12-17T00:00:00.000Z",
};
const researchFinished = { brief: "A saved result from the worker.", sources: [] };
const researchFailed = { brief: "Research failed: fixture failure.", sources: [] };

describe("chat server render (React development build)", () => {
	it("renders an empty teaching chat without throwing", () => {
		assert.match(renderChat([]), /Dev render/);
	});

	it("groups direct PDF reads per edition and distinguishes full images, crops and deferred pages from failures", () => {
		const access = (id: string, action: PdfAccess["action"], coverage: Partial<PdfAccess["coverage"]>, edition = "v2"): LhMessage[] => {
			const { text = [], visual = [] } = coverage;
			const details: PdfAccess = {
				action, edition, path: "/course/notes.pdf", sourceLabel: "Kursnotizen", pagesRead: [...text, ...visual],
				pagesConsulted: action === "search" ? [2, 4] : [...text, ...visual],
				coverage: { total: 40, text, visual, typst: [], partial: [], missingVisual: [], ...coverage },
			};
			const args = { action, path: "@zsf", ...(coverage.cropped ? { crop: { x: 0, y: 0, width: 0.5, height: 1 } } : {}) };
			return [
				assistant(id, [{ type: "toolCall", name: "pdf", id, arguments: args }], "toolUse"),
				{ role: "toolResult", id: "result-" + id, toolCallId: id, toolName: "pdf", content: [], details, isError: false, timestamp: 3 },
			];
		};
		const messages = [
			...access("a", "info", {}, "v1"), ...access("b", "search", { noText: [6, 7] }), ...access("c", "extract", { text: [4, 5] }),
			...access("d", "render", { missingVisual: [6, 8], deferred: [9, 10] }), ...access("e", "render", { visual: [6, 9] }),
			...access("f", "render", { visual: [8], cropped: [8] }), prose("g", "Antwort"),
		];
		const { document } = parseHTML(renderChat(messages, [], { selection: "auto", checks: "adaptive", diagnosis: "active", staleReportIds: ["result-a"] }));
		assert.equal(document.querySelector('[data-testid^="dispatch-"]'), null);
		const evidence = document.querySelector('[data-testid="read-evidence"]')!;
		assert.match(evidence.querySelector("summary")!.textContent!, /Quellenzugriffe · 6/);
		assert.equal(evidence.querySelectorAll("li").length, 2);
		assert.match(evidence.textContent!, /Dateistand bei letzter Prüfung verändert.*Bildabruf fehlgeschlagen für S. 8/);
		assert.match(evidence.textContent!, /Stand v1.*Übersicht · 40 Seiten.*Stand v2.*Text S. 4–5.*Seitenbild S. 6, 9.*Ausschnitt S. 8.*Nur Suchtreffer S. 2.*Bild zurückgestellt S. 10/);
		assert.match(evidence.textContent!, /Kein durchsuchbarer Text auf S. 6–7/);
	});

	it("keeps open awards distinct from zero and labels a subtotal until all points are assigned", () => {
		const card = (args: PointsInput) => parseHTML(renderChat([
			assistant("a", [{ type: "toolCall", name: SUM_POINTS_TOOL, id: "c", arguments: args }], "toolUse"),
			{ role: "toolResult", id: "r", toolName: SUM_POINTS_TOOL, toolCallId: "c", content: [], details: sumPoints(args), isError: false, timestamp: 4 },
		])).document.querySelector('[data-testid="points-card"]')!;
		const items = [{ item: "A", max: 1, points: 0 }, { item: "B", max: 1, points: 0.5 }];
		const open = card({ items: [...items, { item: "C", max: 1, note: "Markierung unklar" }] });
		assert.match(open.querySelector("summary")!.textContent!, /Zwischensumme · 0.5 \/ 3.*1 offen/);
		assert.match(open.querySelector("tbody")!.textContent!, /0 \/ 1.*offen \/ 1.*Markierung unklar/);
		assert.match(card({ items, total: 4 }).textContent!, /Zwischensumme.*2 P. nicht zugeordnet/);
		assert.match(card({ items }).textContent!, /Punktesumme · 0.5 \/ 2/);
	});

	it("ties the PDF audit to the answer after delivery, keeping search hits and warnings distinct", () => {
		const pdf = { ...researchJob, kind: "pdf" as const, id: "pdf-1", toolCallId: "call-pdf" };
		const report = buildSubagentSteer(pdf, {
			path: "/course/notes.pdf", sourceLabel: "Kursnotizen", question: "What?", brief: "claims p. 135",
			pagesRead: [4, 5, 6, 8], pagesConsulted: [2, 4, 5, 6, 8],
			coverage: { total: 140, text: [4, 5, 6], visual: [8], typst: [], partial: [4], missingVisual: [6] },
		});
		const messages: LhMessage[] = [...toolStep("pdf"), prose("waiting", "Please wait"), report, prose("a", "Here it is"),
			{ role: "user", id: "u", content: "Follow up", timestamp: 7 }, prose("b", "Another reply")];
		const html = renderChat(messages);
		assert.ok(html.indexOf("Here it is") < html.indexOf('data-testid="read-evidence"'));
		assert.ok(html.indexOf('data-testid="read-evidence"') < html.indexOf("Follow up"));
		const { document } = parseHTML(html);
		const [audit, ...others] = document.querySelectorAll('[data-testid="read-evidence"]');
		assert.equal(others.length, 0);
		assert.match(audit!.textContent!, /Kursnotizen.*PDF S. 4–6, 8.*Text gekürzt auf S. 4.*Nur Suchtreffer S. 2/);
		assert.doesNotMatch(audit!.textContent!, /135/);
		assert.match(audit!.firstElementChild!.textContent!, /Seitenbild fehlt für S. 6/);
		assert.equal(audit!.querySelector("details")!.hasAttribute("open"), false);
		assert.equal(document.querySelector("details[data-read-report]")?.getAttribute("data-read-report"), report.id);
		const stale = renderChat(messages, [], { selection: "auto", checks: "adaptive", diagnosis: "active", staleReportIds: [report.id] });
		assert.match(stale, /Dateistand bei letzter Prüfung verändert/);
		assert.match(renderChat([report]), /Seitenbild fehlt für S. 6/);
	});

	it("shows successful file reads and failed reads, never counts the dispatch ACK or learner abort as evidence", () => {
		const pdf = { ...researchJob, kind: "pdf" as const, id: "pdf-2", toolCallId: "call-pdf" };
		assert.doesNotMatch(renderChat([...toolStep("pdf"), buildAbortSteer(pdf), prose("a", "Fertig")]), /read-evidence/);
		const read = (id: string, isError: boolean): LhMessage[] => [
			assistant(id, [{ type: "toolCall", name: "read", arguments: { path: `/course/${id}.md` }, id: "legacy" }], "toolUse"),
			{ role: "toolResult", id: "result" + id, toolName: "read", toolCallId: "legacy", isError,
				content: [{ type: "text", text: "Result" }], details: "Result", timestamp: 4 },
		];
		const { document } = parseHTML(renderChat([...read("index", false), ...read("chapter", false), ...read("missing", true), prose("a", "Fertig")]));
		const audit = document.querySelector('[data-testid="read-evidence"]')!;
		assert.match(audit.firstElementChild!.textContent!, /missing.md · Leseversuch fehlgeschlagen/);
		assert.match(audit.querySelector("summary")!.textContent!, /Quellenzugriffe · 3/);
		assert.match(audit.querySelector("li")!.textContent!, /index.md.*Dateiauszug abgerufen/);
		assert.deepEqual([...document.querySelectorAll("details[data-read-report]")].map(el => el.getAttribute("data-read-report")), ["read-0-0", "read-2-0"]);
	});

	it("shows the specific Antigravity tool refusal on the ordinary retry card", () => {
		const request: LhMessage = { id: "file-question", role: "user", timestamp: 1, content: "Can you read this file?" };
		const failed = { ...assistant("tool-refusal", [], "error"), provider: "antigravity", errorMessage: ANTIGRAVITY_TOOL_REQUEST_UNANSWERED };
		const html = renderChat([request, failed]);
		assert.match(html, /border-destructive\/50 bg-destructive\/10[^>]*><span>Ein Fehler ist aufgetreten: /);
		assert.ok(html.includes(ANTIGRAVITY_TOOL_REQUEST_UNANSWERED));
		assert.match(html, /data-testid="retry-failed-turn"/);
	});

	it("renders known job outcomes on the first paint, before the jobs feed can respond", () => {
		const time = "2026-12-17T00:00:00.000Z";
		const jobs: JobRecord[] = ([
			["research", "done"], ["demo", "error"], ["visual", "running"],
		] as const).map(([kind, status]) => ({
			id: `job-${kind}`, kind, status, chatId: "chat_dev_render", toolCallId: `call-${kind}`,
			createdAt: time, updatedAt: time, activity: "working on the fixture",
		}));
		const html = renderChat(jobs.flatMap(job => toolStep(job.kind)), jobs);
		assert.match(html, /data-testid="dispatch-settled"[^>]*>.*?Recherche<\/span><span>abgeschlossen<\/span>/);
		assert.match(html, /data-testid="dispatch-settled"[^>]*>.*?Demo<\/span><span>fehlgeschlagen<\/span>/);
		assert.equal(html.match(/data-testid="dispatch-card"/g)?.length, 1);
		assert.match(html, /aria-label="Grafik läuft"/);
		assert.doesNotMatch(html, /data-testid="dispatch-unavailable"|· \d+s/);
	});

	for (const [result, status, returnCard] of [
		[researchFinished, "abgeschlossen", "research-complete-badge"], [researchFailed, "fehlgeschlagen", "research-brief-card"],
	] as const) {
		it(`shows ${status} from the saved research return with no matching job`, () => {
			const html = renderChat([...toolStep("research"), buildSubagentSteer(researchJob, result)]);
			assert.match(html, new RegExp(`data-testid="dispatch-settled"[^>]*>.*?Recherche</span><span>${status}</span>`));
			assert.match(html, new RegExp(`data-testid="${returnCard}"`));
			assert.doesNotMatch(html, /aria-label="Recherche running"|Status nicht verfügbar/);
		});
	}

	it("uses the exact saved return over a running or contradictory terminal job", () => {
		for (const [jobStatus, expected, result] of [
			["running", "abgeschlossen", researchFinished], ["running", "fehlgeschlagen", researchFailed],
			["done", "fehlgeschlagen", researchFailed], ["error", "abgeschlossen", researchFinished],
		] as const) {
			const html = renderChat([...toolStep("research"), buildSubagentSteer(researchJob, result)], [{ ...researchJob, status: jobStatus }]);
			assert.match(html, new RegExp(`data-testid="dispatch-settled"[^>]*>.*?Recherche</span><span>${expected}</span>`));
			assert.doesNotMatch(html, /aria-label="Recherche running"|checking sources/);
		}
	});

	it("shows a static unknown status with neither a job nor an exact return", () => {
		for (const notices of [[], [buildSubagentSteer({ ...researchJob, toolCallId: "call-other" }, researchFinished)]]) {
			const html = renderChat([...toolStep("research"), ...notices]);
			assert.match(html, /data-testid="dispatch-unavailable"[^>]*>.*?Recherche<\/span><span>Status nicht verfügbar<\/span>/);
			assert.doesNotMatch(html, /aria-label="Recherche running"|data-testid="dispatch-settled"/);
		}
	});

	it("doesn't attach an orphan return to a later dispatch that reuses its call ID", () => {
		const html = renderChat([buildSubagentSteer(researchJob, researchFinished), ...toolStep("research")]);
		assert.match(html, /data-testid="dispatch-unavailable"/);
		assert.doesNotMatch(html, /data-testid="dispatch-settled"/);
		assert.match(html, /data-testid="research-complete-badge"/);
	});

	it("doesn't attach an orphan return when the dispatch ACK names a different job", () => {
		const ack = "Dispatched (job job-new-research). Continue teaching.";
		const step = toolStep("research").map(message => message.role === "toolResult" ? { ...message, details: ack, content: [{ type: "text" as const, text: ack }] } : message);
		const notice = buildSubagentSteer(researchJob, researchFinished);
		const html = renderChat([...step, notice]);
		assert.match(html, /data-testid="dispatch-unavailable"/);
		assert.doesNotMatch(html, /data-testid="dispatch-settled"/);
		assert.match(html, /data-testid="research-complete-badge"/);
	});

	it("doesn't attach a saved return to ambiguous calls in a legacy transcript", () => {
		const secondCall = toolStep("research").map(message => ({ ...message, id: `${message.id}-second` }));
		const html = renderChat([...toolStep("research"), ...secondCall, buildSubagentSteer(researchJob, researchFinished)]);
		assert.match(html, /data-testid="dispatch-unavailable"/);
		assert.doesNotMatch(html, /data-testid="dispatch-settled"/);
	});

	it("recovers a plugin dispatch from a saved return without a job record", () => {
		const toolName = "fixture_worker";
		const pluginJob: JobRecord = { ...researchJob, kind: "plugin", toolCallId: `call-${toolName}` };
		const result = { pluginId: "fixture", toolName, input: {}, text: "Checked the sample.", outcome: { id: "fixture-task", status: "succeeded", result: {} } } as const;
		function renderWithAck(jobId: string) {
			const step = toolStep(toolName).map(message => message.role === "toolResult" ? { ...message, details: { jobId, dispatched: true } } : message);
			return renderChat([...step, buildSubagentSteer(pluginJob, result)]);
		}
		const html = renderWithAck(pluginJob.id);
		assert.match(html, /data-testid="dispatch-settled"[^>]*>.*?Plugin-Prozess<\/span><span>abgeschlossen<\/span>/);
		assert.equal(html.match(/data-testid="dispatch-settled"/g)?.length, 1);
		assert.match(html, /data-testid="plugin-worker-result"/);
		const mismatched = renderWithAck("job-another-plugin-task");
		assert.match(mismatched, /data-testid="dispatch-unavailable"/);
		assert.doesNotMatch(mismatched, /data-testid="dispatch-settled"/);
	});

	for (const [notice, testId] of [
		[buildAbortSteer(researchJob), "job-aborted-badge"],
		[buildJobFailureSteer(researchJob, "Fixture recovery failure"), "job-delivery-failure"],
	] as const) {
		it(`shows failed from the saved ${testId} notice without changing the notice`, () => {
			const html = renderChat([...toolStep("research"), notice]);
			assert.match(html, /data-testid="dispatch-settled"[^>]*>.*?Recherche<\/span><span>fehlgeschlagen<\/span>/);
			assert.match(html, new RegExp(`data-testid="${testId}"`));
			assert.doesNotMatch(html, /aria-label="Recherche running"|Status nicht verfügbar/);
		});
	}

	it("ends a prose run with one rule before the tools, not after them", () => {
		const tools = ["query_sessions", "grep_sessions", "read"];
		const html = renderChat([
			prose("intro", "fixture prose before"), ...tools.flatMap(toolStep), prose("lesson", "fixture prose after"),
		]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "transcript-prose-rule", ...tools, "fixture prose after"]);
		for (const tool of tools) assert.ok(html.includes(`id="${messageAnchorId(tool)}"`), `step anchor for ${tool}`);
	});

	it("skips a settled blank text block between plain tool calls", () => {
		const html = renderChat([
			...toolStep("ls"), prose("blank", " \n"), ...toolStep("read"),
		]);
		assert.deepEqual(stepsInOrder(html), ["ls", "read"]);
	});

	it("draws one rule when a settled invisible step follows prose before a plain tool", () => {
		const html = renderChat([
			prose("intro", "fixture prose before"), ...toolStep("plan_init"), ...toolStep("read"),
		]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "transcript-prose-rule", "read"]);
	});

	it("separates prose inside one step, not thinking from tools or parallel tools from one another", () => {
		const html = renderChat([
			assistant("think", [
				{ type: "thinking", thinking: "A real reasoning block" }, { type: "thinking", thinking: "Another thought" },
				{ type: "text", text: "fixture prose before" },
				{ type: "toolCall", id: "call-read", name: "read", arguments: { path: "visible.txt" } },
				{ type: "toolCall", id: "call-ls", name: "ls", arguments: {} },
			], "toolUse"), ...toolStep("grep"),
			assistant("think-again", [{ type: "thinking", thinking: "More thinking after the tools" }]),
		]);
		assert.deepEqual(stepsInOrder(html), ["ÜBERLEGUNGEN DER KI", "fixture prose before", "transcript-prose-rule", "read", "ls", "grep", "ÜBERLEGUNGEN DER KI"]);
		assert.match(html, /visible\.txt/);
	});

	it("ends tutor prose before a learner band unless a labeled cut already marks the handoff", () => {
		const user = { id: "learner", role: "user", timestamp: 1, content: "Keep going." } as const;
		const cut = newCompactionMarker("Not visible", { firstKeptMessageId: user.id, tokensBefore: 2000, at: "fixture" });
		const question = (id: string) => [assistant(id, [{ type: "toolCall", id, name: "ask_user_question", arguments: { question: "Why?" } }], "toolUse"),
			newAnswerResult(id, "ask_user_question", { kind: "ask", questionText: "Why?", text: "An answer", answers: [], dontKnow: false, answeredAt: "fixture" })];
		const html = renderChat([prose("intro", "fixture prose before"), user, prose("lesson", "fixture prose after"), ...question("q1"), ...question("q2")]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "transcript-prose-rule", "user-message", "fixture prose after", "transcript-prose-rule", "answered-card", "answered-card"]);
		assert.deepEqual(stepsInOrder(renderChat([prose("intro", "fixture prose before"), user, cut])), ["fixture prose before", "compaction-cut-divider", "user-message", "compaction-divider"]);
	});

	it("places saved reading thinking in the learner run and keeps answer thinking in the native card", () => {
		const learner = { id: "learner", role: "user", timestamp: 1, content: "Keep going." } as const;
		const question = assistant("question", [{ type: "toolCall", id: "call", name: "ask_user_question", arguments: { question: "Why?" } }], "toolUse");
		const answer = newAnswerResult("call", "ask_user_question", { kind: "ask", questionText: "Why?", text: "My answer", readingThinking: "My reading thought", thinking: "My answer thought", answers: [], dontKnow: false, answeredAt: "fixture" });
		const { document } = parseHTML(renderChat([learner, question, answer]));
		const reading = document.querySelector('[data-testid="reading-thinking-block"]')!;
		assert.match(reading.textContent, /My reading thought/);
		assert.equal(reading.querySelector("button")?.getAttribute("aria-expanded"), "true");
		const readingRow = reading.closest(".lh-transcript-action-entry");
		assert.ok(readingRow);
		assert.equal(readingRow.previousElementSibling?.className, "lh-transcript-space", "another learner entry starts a compact seam");
		assert.equal(readingRow.nextElementSibling?.className, "lh-transcript-space lh-transcript-space-change");
		const card = document.querySelector('[data-testid="answered-card"]')!;
		const cardRow = card.closest(".lh-transcript-action-entry");
		assert.ok(cardRow);
		assert.equal(readingRow.nextElementSibling?.nextElementSibling, cardRow);
		assert.match(card.querySelector('[data-testid="your-thinking"]')?.textContent ?? "", /My answer thought/);
		assert.ok(cardRow.querySelector('[data-side-segment-id="question"]'), "the card, not the reading row, owns the segment action");
	});

	it("keeps a READ between thinking disclosures even across provider steps", () => {
		const thought = (id: string) => assistant(id, [{ type: "thinking", thinking: `Thought ${id}` }]);
		const html = renderChat([thought("a"), thought("b"), ...toolStep("read"), thought("c"), thought("d")]);
		assert.deepEqual(stepsInOrder(html), ["ÜBERLEGUNGEN DER KI", "read", "ÜBERLEGUNGEN DER KI"]);
	});

	it("keeps the teaching cut after the plan presentation inside an assistant group", () => {
		const quiz = assistant("teach", [{ type: "toolCall", id: "quiz", name: "quiz", arguments: { nodeId: "lesson", question: "Why?" } }], "toolUse");
		const answer = newAnswerResult("quiz", "quiz", { kind: "quiz", questionText: "Why?", answers: [], dontKnow: true, answeredAt: "fixture" });
		const html = renderChat([prose("assessment", "fixture prose before"), ...toolStep("probe_done"),
			buildProbeHandoffSteer("chat_dev_render"), prose("plan", "fixture prose after"), quiz, answer]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "transcript-prose-rule", "phase-divider-plan", "fixture prose after", "phase-divider-teach", "answered-card"]);
	});

	it("spaces full Research and PDF briefs as cards, but keeps compact completion lines in the work run", () => {
		const pdfJob = { ...researchJob, kind: "pdf" as const, id: "job-pdf", toolCallId: "call-pdf" };
		const pdf = { path: "fixture.pdf", question: "What is on page one?", pagesRead: [], pagesConsulted: [] };
		const cases = [
			[researchJob, researchFailed, "research-brief-card", true],
			[researchJob, researchFinished, "research-complete-badge", false],
			[pdfJob, { ...pdf, brief: "PDF failed: fixture failure." }, "pdf-brief-card", true],
			[pdfJob, { ...pdf, brief: "A saved result from the PDF reader." }, "pdf-complete-badge", false],
		] as const;
		const thought = assistant("thought", [{ type: "thinking", thinking: "Consider the result." }]);
		for (const [job, result, testId, full] of cases) {
			const { document } = parseHTML(renderChat([buildSubagentSteer(job, result), thought]));
			assert.ok(document.querySelector(`[data-testid="${testId}"]`), `renders ${testId}`);
			const row = document.querySelector('[data-slot="collapsible-trigger"]')?.closest(".lh-transcript-action-entry");
			assert.ok(row, `Überlegungen follows ${testId}`);
			assert.equal(row.previousElementSibling?.className, full ? "lh-transcript-space lh-transcript-space-change" : "lh-transcript-space", testId);
			assert.equal(document.querySelector('[data-testid="transcript-prose-rule"]'), null, "neither seam is a prose boundary");
		}
	});

	it("gives a sub-agent return one leading rule, not a sandwich", () => {
		const html = renderChat([prose("intro", "fixture prose before"), buildSubagentSteer(researchJob, researchFinished), prose("lesson", "fixture prose after")]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "transcript-prose-rule", "research-complete-badge", "fixture prose after"]);
	});

	it("reads ordinary text and send_to_user output as one prose run, without a trailing rule", () => {
		const sentProse = assistant("output", [{ type: "toolCall", id: "send", name: "send_to_user", arguments: { message: "fixture prose after" } }], "toolUse");
		const html = renderChat([prose("intro", "fixture prose before"), sentProse, prose("continuation", "Still the lesson.")]);
		assert.deepEqual(stepsInOrder(html), ["fixture prose before", "fixture prose after"]);
		assert.ok(html.includes(`id="${messageAnchorId(sentProse.id)}"`));
	});
});
