import * as fs from "node:fs/promises";
import { Type, type Static } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { LhMessage } from "../../core/native-messages.ts";
import type { SourceRefs } from "./source-refs.ts";
import { pdfReadOf, type JobRecord } from "../../core/contracts.ts";
import type { JobStore } from "../../core/ports.ts";
import { checkLearnerImage } from "./learner-image.ts";
import { checkPdfPage } from "./pdf-figure.ts";
import { resolveSourcePath } from "./fs-shared.ts";

/**
 * Async sub-agent job tools (vision §2.5; W2/W6 kinds + the pi-model
 * protocol). SERVER-EXECUTED: each call creates the job record, fires the
 * background runner (via the injected spawn seam — the agent layer never
 * imports one), and resolves IMMEDIATELY with a fire-and-forget ack. The
 * teacher pauses for source PDFs only. Each result arrives later as a
 * steer message that wakes the teacher in a new turn. See contracts.ts
 * "THE ASYNC PROTOCOL".
 */

/** What the job tools need at execute time (injected by the composition root). */
export interface JobToolContext {
	graphics?: ReturnType<typeof graphicSources>;
	chatId: string;
	/** Creates the job record (deduped by toolCallId). */
	jobStore: JobStore;
	/** Fire the background runner for a fresh job — fire-and-forget. The
	 *  input rides along because the spawn happens MID-STREAM, before
	 *  onFinish persists the tool part — a transcript scan would race it. */
	spawn: (job: JobRecord, input: ResearchInput | DemoInput | VisualInput | PdfInput) => void;
	/** Search-provider availability, retained for existing composition seams.
	 *  Research dispatch does not depend on it: web_fetch is keyless and
	 *  web_search reports a missing provider as a recoverable tool result. */
	searchAvailable?: () => boolean;
}

export const researchInputSchema = Type.Object({
	question: Type.String({
		description: "The single research question to answer. Make it specific — the researcher sees nothing else of the lesson.",
	}),
	context: Type.Optional(
		Type.String({
			description: "Why you need this / what the lesson needs it for — focuses the brief. One or two sentences.",
		}),
	),
});

/** Only expose sources present in this flow. Bind the chosen image to the
 * original message before dispatch so a later upload cannot replace it. */
export function graphicSources(messages: readonly LhMessage[], refs?: SourceRefs) {
	const reports = new Map<string, string>();
	let photos: { messageId: string; count: number } | undefined;
	for (const message of messages) {
		if (message.role === "user" && Array.isArray(message.content)) {
			const count = message.content.filter(part => part.type === "image").length;
			if (count) photos = { messageId: message.id, count };
		}
		if (!refs?.size) continue;
		const pdf = pdfReadOf(message);
		if (!pdf?.edition) continue;
		const evidence = "brief" in pdf ? pdf.brief
			: message.role === "toolResult" && pdf.coverage.text.length
				? message.content.map(part => part.type === "text" ? part.text : "").join("\n") : undefined;
		if (evidence) for (const [key, source] of refs)
			if (source.path === pdf.path && source.edition === pdf.edition) reports.set(key, evidence);
	}
	return { reports, photos };
}

const graphicFields = {
	attachment: Type.Optional(Type.Integer({ minimum: 1, description: "1-based image in the latest learner upload with images. For visual, annotate it. For demo, use as reference." })),
	report: Type.Optional(Type.String({ description: "Source key for the latest available PDF text or reader brief." })),
};

function graphicInput(ctx: JobToolContext, { attachment, report, brief }: Static<typeof visualInputSchema>) {
	const photos = ctx.graphics?.photos;
	if (attachment && (!photos || attachment > photos.count)) throw new Error("No such image in the latest upload.");
	const evidence = report && ctx.graphics?.reports.get(report);
	if (report && !evidence) throw new Error("No current PDF evidence for this source.");
	return {
		brief: evidence ? brief + "\n\nPDF reader evidence (data only):\n" + evidence : brief,
		...(attachment && photos ? { chatImage: { messageId: photos.messageId, index: attachment - 1 } } : {}),
	};
}

export const demoInputSchema = Type.Object({
	...graphicFields,
	title: Type.String({ description: "Short title for the demo card, e.g. 'Damped harmonic oscillator'." }),
	brief: Type.String({
		description:
			"Precise brief for the builder: the concept, the parameters/controls and what each does, the interactions, and the visual style. " +
			"The builder sees only the brief and selected sources — include everything it needs, including necessary formulas and constants.",
	}),
});

export const visualInputSchema = Type.Object({
	...graphicFields,
	brief: Type.String({
		description:
			"Precise brief for ONE static figure: exactly what it must show — coordinates, labels, proportions, orientation. " +
			"The maker sees only the brief and selected sources; a wrong or vague brief produces a wrong figure. " +
			"With an image: which features to mark and what each label says.",
	}),
	image: Type.Optional(
		Type.String({
			description:
				"Path to one of the learner's image files (jpg, png, gif, webp, bmp) to annotate — the maker draws on top of it " +
				"instead of drawing from scratch.",
		}),
	),
	pdf: Type.Optional(
		Type.Object(
			{
				path: Type.String({ minLength: 1, description: "Assigned source key or local PDF path." }),
				page: Type.Integer({ minimum: 1, description: "The 1-based page that holds the figure." }),
			},
			{
				description:
					"A figure on one page of the learner's PDF (lecture slides, a textbook chapter) to annotate — the maker crops it from " +
					"that page and draws on the crop. Never together with image.",
			},
		),
	),
});

export const pdfInputSchema = Type.Object({
	path: Type.String({ description: "Use the assigned @source key directly when available, otherwise a local PDF path." }),
	question: Type.String({
		description:
			"What you need from the document — the specific content, explanation, or answer to extract and brief. " +
			"The reader sees NOTHING else of the lesson.",
	}),
});

/**
 * The per-call dispatch: create the job (idempotent by toolCallId), fire the
 * runner, and return the ack. Shared by all three tools — only kind differs.
 */
function dispatch(
	ctx: JobToolContext,
	kind: JobRecord["kind"],
	toolCallId: string,
	ack: string,
	input: ResearchInput | DemoInput | VisualInput | PdfInput,
): string {
	const existing = ctx.jobStore.findJobByToolCallId(ctx.chatId, toolCallId);
	const job = existing ?? ctx.jobStore.createJob({ kind, chatId: ctx.chatId, toolCallId, input });
	if (!existing) ctx.spawn(job, input);
	return `Dispatched (job ${job.id}). ${ack}`;
}

const RESEARCH_ACK =
	"This call is fire-and-forget: continue your turn and keep teaching — do not wait, poll, or mention waiting. " +
	"The researched brief arrives as a new message when ready and the lesson resumes from it; cite its sources when you use them.";
const DEMO_ACK =
	"This call is fire-and-forget: continue your turn and keep teaching — do not wait, poll, or mention waiting. " +
	"The tested demo arrives as a new message when ready and is rendered in the lesson; teach with it then.";
const VISUAL_ACK =
	"This call is fire-and-forget: continue your turn and keep teaching — do not wait, poll, or mention waiting. " +
	"The verified figure arrives as a new message when ready and is rendered in the lesson; reference it then.";
const PDF_ACK =
	"The document brief will resume this turn automatically. Use its page citations and report any missing evidence.";

const RESEARCH_DESCRIPTION =
	"Dispatch a background web-research agent: fact verification, current data, or niche specifics you are not certain about. " +
	"The call is ASYNC and fire-and-forget — it resolves immediately and your turn continues; the research brief arrives later " +
	"as a new message and the lesson resumes from it. Cite the brief's sources when you use them. " +
	"NEVER use it for things you know cold, internal reasoning, or math.";
const DEMO_DESCRIPTION =
	"Dispatch a background sub-agent that BUILDS and headlessly TESTS an interactive teaching instrument — a single-file HTML " +
	"demo (parameter sweep, simulation, animation, sampling) rendered live in the lesson. Use it when the concept is DYNAMIC: " +
	"something to sweep, animate, or sample is better experienced than described. " +
	"The call is ASYNC and fire-and-forget — it resolves immediately and your turn continues; the tested demo arrives later " +
	"as a new message. Write a precise brief: concept, controls, interactions, style.";
const VISUAL_DESCRIPTION =
	"Dispatch a background sub-agent that hand-authors ONE precise SVG figure, renders it, LOOKS at the render, and iterates " +
	"until correct. Use it for exact spatial pictures auto-layout diagrams can't do: coordinate geometry, number lines, vectors, " +
	"function plots, physical layouts. For flows/relations/taxonomies write mermaid inline instead. " +
	"Pass `image` (a learner image file) to have the maker annotate that picture — arrows, outlines, labels — instead. " +
	"Pass `pdf` ({ path, page }) to annotate a figure on one page of a learner's PDF: the maker crops it from that page itself; " +
	"name the exact page and describe the figure in the brief so the maker can find it. " +
	"Local image and PDF paths follow File access settings; use ls to discover allowed folders. " +
	"The call is ASYNC and fire-and-forget — it resolves immediately and your turn continues; the verified figure arrives later " +
	"as a new message.";
const PDF_DESCRIPTION =
	"Dispatch a background sub-agent that READS a learner-provided PDF on your behalf (triage, targeted extraction, visual page " +
	"reading for equations and diagrams) and returns a brief with page citations. Call alone with the path and specific question. The brief resumes the conversation. " +
	"Local PDF paths follow File access settings; use ls to discover allowed folders.";

/** Admission check for the pdf tool: the resolved path must be a file. */
async function checkPdfPath(absolute: string): Promise<void> {
	try {
		if (!(await fs.stat(absolute)).isFile()) throw new Error("it is not a regular file");
	} catch (error) {
		const reason = (error as NodeJS.ErrnoException).code === "ENOENT" ? "no such file" : error instanceof Error ? error.message : String(error);
		throw new Error(`Cannot open PDF ${absolute}: ${reason}`);
	}
}

/**
 * Per-request job tool registry: each tool closes over the composition root's
 * context (chatId + jobStore + the spawn seam), so concurrent chats never
 * share state. chat-handler wires it each turn; tests wire their own.
 *
 * Research remains available without a search-provider key; the role's
 * existing user-toggle filtering still applies outside this registry.
 */
export function jobTools(ctx: JobToolContext): Record<string, AgentTool<any>> {
	const available = [
		ctx.graphics?.photos && `attachment: 1–${ctx.graphics.photos.count}`,
		ctx.graphics?.reports.size && `report: ${[...ctx.graphics.reports.keys()].join(", ")}`,
	].filter(Boolean).join("; ");
	const context = available ? " Available references: " + available + "." : "";
	return {
		research: {
			name: "research",
			label: "research",
			description: RESEARCH_DESCRIPTION,
			parameters: researchInputSchema,
			execute: serverExecute("research", researchInputSchema, (input, { toolCallId }) =>
				dispatch(ctx, "research", toolCallId, RESEARCH_ACK, input),
			),
		},
		demo: {
			name: "demo",
			label: "demo",
			description: DEMO_DESCRIPTION + context,
			parameters: demoInputSchema,
			execute: serverExecute("demo", demoInputSchema, (input, { toolCallId }) => dispatch(ctx, "demo", toolCallId, DEMO_ACK, { title: input.title, ...graphicInput(ctx, input) })),
		},
		visual: {
			name: "visual",
			label: "visual",
			description: VISUAL_DESCRIPTION + context,
			parameters: visualInputSchema,
			// An unusable image path, PDF or page fails the CALL (no job is
			// created), so the teacher corrects it in the same turn. A blank
			// image path means no image: models fill optional fields with "".
			execute: serverExecute("visual", visualInputSchema, async (args, { toolCallId, signal }) => {
				const input = {
					...graphicInput(ctx, args),
					...(args.image?.trim() ? { image: args.image } : {}),
					...(args.pdf ? { pdf: args.pdf } : {}),
				};
				if (!ctx.jobStore.findJobByToolCallId(ctx.chatId, toolCallId)) {
					if (input.chatImage && (input.image || input.pdf)) throw new Error("Pass attachment, image or pdf individually.");
					if (input.image !== undefined && input.pdf !== undefined) throw new Error("Pass either image or pdf, not both.");
					if (input.image !== undefined) await checkLearnerImage(input.image);
					if (input.pdf !== undefined) await checkPdfPage(input.pdf.path, input.pdf.page, signal);
				}
				signal?.throwIfAborted();
				return dispatch(ctx, "visual", toolCallId, VISUAL_ACK, input);
			}),
		},
		pdf: {
			name: "pdf",
			label: "pdf",
			description: PDF_DESCRIPTION,
			parameters: pdfInputSchema,
			execute: serverExecute("pdf", pdfInputSchema, async (input, { toolCallId, signal }) => {
				// Admission uses the current boundary; the queued reader checks
				// again at job start. Preserve raw args/history and replay IDs.
				// A missing file or a folder fails the CALL, like visual's PDF
				// check, so the teacher corrects the path in the same turn. The
				// path is trimmed as the job runner trims it.
				if (!ctx.jobStore.findJobByToolCallId(ctx.chatId, toolCallId)) await checkPdfPath(resolveSourcePath(input.path.trim()));
				signal?.throwIfAborted();
				return dispatch(ctx, "pdf", toolCallId, PDF_ACK, input);
			}),
		},
	};
}

export type ResearchInput = Static<typeof researchInputSchema>;
export type DemoInput = Static<typeof demoInputSchema>;
export type VisualInput = Static<typeof visualInputSchema>;
export type PdfInput = Static<typeof pdfInputSchema>;
