"use client";

import { ArrowUpRightIcon, TriangleAlertIcon } from "lucide-react";
import {
	filePathLabel, isPdfAccess, isSubagentFailure, pdfPageRanges as pages, QUESTION_TOOLS, transcriptViewSource,
	type LhViewMessage, type LhViewPart, type PdfAccess, type PdfResult, type SubagentArtifactData, type SubagentResultMeta, type VisualResult,
} from "@/src/core";
import { TranscriptChevron, TranscriptSummary } from "./transcript-entry";

interface Access {
	path: string;
	label?: string;
	reportId?: string;
	delivery?: LhViewMessage;
	pdf?: PdfResult;
	direct?: (PdfAccess & { region?: string })[];
	annotation?: VisualResult["image"];
	warning?: string;
}

// Some older providers reused tool call IDs. Resolve a particular projected
// occurrence within this transcript, just like the native tool card.
export function readReportId(part: LhViewPart) {
	const source = transcriptViewSource(part);
	if (source?.contentIndex !== undefined) return `read-${source.messageIndex}-${source.contentIndex}`;
}

const STALE = "Dateistand bei letzter Prüfung verändert oder nicht überprüfbar";

function pdfAccess(pdf: PdfResult, delivery: LhViewMessage, stale: boolean): Access {
	const source = { path: pdf.path || "PDF", label: pdf.sourceLabel };
	if (isSubagentFailure("pdf", pdf)) return { ...source, warning: "PDF-Auswertung fehlgeschlagen" };
	const missing = pdf.coverage?.missingVisual;
	const warning = stale ? STALE
		: missing?.length ? `Seitenbild fehlt für S. ${pages(missing)}`
		: pdf.pagesRead?.length ? undefined
		: pdf.pagesRead && pdf.pagesConsulted?.length ? "Nur Suchtreffer erhalten" : "Keine gelesene Seite belegt";
	return { ...source, delivery, reportId: delivery.id, pdf, warning };
}

// Keep separate editions separate, even when a file changed mid-answer.
function addPdfAccess(pending: Access[], pdf: PdfAccess, crop: unknown, stale: boolean) {
	const read = { ...pdf, region: JSON.stringify(crop, ["x", "y", "width", "height"]) };
	const previous = pending.find(entry => entry.path === read.path && entry.direct?.[0]?.edition === read.edition);
	if (previous?.direct) {
		previous.direct.push(read);
		if (stale) previous.warning = STALE;
	} else {
		pending.push({ path: read.path, label: read.sourceLabel, direct: [read], warning: stale ? STALE : undefined });
	}
}

// A successful crop is evidence for its own region only. Match retries
// within this answer so a recovered failure does not stay on screen.
function missingImages(reads: NonNullable<Access["direct"]>) {
	const missing = reads.flatMap(read => read.coverage.missingVisual.filter(page =>
		!reads.some(other => read.region === other.region && other.coverage.visual.includes(page))));
	return missing.length ? `Bildabruf fehlgeschlagen für S. ${pages(missing)}` : undefined;
}

/** Project actual returns, never a dispatch ACK, a source registration or
 * model prose. A PDF delivery is user-shaped but belongs to the answer
 * following it. An answered quiz can split two replies inside one view row. */
export function readEvidenceByAnswer(messages: readonly LhViewMessage[], staleReportIds?: readonly string[]) {
	const byPart = new Map<LhViewPart | LhViewMessage, Access[]>();
	const stale = new Set(staleReportIds);
	const requests = new Map<string, string>();
	let pending: Access[] = [];
	let anchor: LhViewPart | undefined;
	const flush = () => {
		if (anchor && pending.length) byPart.set(anchor, pending);
		// If there is no answer, the delivery card already shows the brief
		// or failure. Surface any additional coverage warning beside it.
		else for (const access of pending) {
			if (access.delivery && access.warning) byPart.set(access.delivery, [access]);
		}
		anchor = undefined;
		pending = [];
	};
	for (const message of messages) {
		if (message.role === "user") {
			const meta = (message.metadata as { subagentResult?: SubagentResultMeta } | undefined)?.subagentResult;
			if (meta) {
				if (anchor) flush();
				const data = message.parts.find(part => part.type === "data-subagent-artifact")?.data as SubagentArtifactData | undefined;
				if (meta.kind === "pdf") {
					if (data?.kind === "pdf") pending.push(pdfAccess(data.result as PdfResult, message, stale.has(message.id)));
					else if (meta.failure) pending.push({ path: requests.get(meta.toolCallId) ?? "PDF", warning: "PDF-Bericht nicht eingetroffen" });
				} else if (data?.kind === "visual" && !isSubagentFailure("visual", data.result)) {
					const image = (data.result as VisualResult).image;
					if (image?.path) pending.push({ path: image.path, annotation: image });
				}
			} else if (message.parts.some(p => p.type === "text" || p.type === "image" || p.type.startsWith("data-practice-") || p.type === "data-plugin-problem-submission")) {
				flush();
			}
			continue;
		}
		for (const part of message.parts) {
			if (part.type === "tool-read" || part.type === "tool-pdf") {
				const { path, crop } = (part.input as { path?: unknown; crop?: unknown } | undefined) ?? {};
				if (typeof path !== "string" || !path) continue;
				if (part.state === "output-error" && part.errorText !== "Operation aborted") {
					pending.push({ path, warning: "Leseversuch fehlgeschlagen" });
				} else if (part.type === "tool-pdf") {
					if (part.state !== "output-available" || part.result?.isError !== false || !isPdfAccess(part.output)) {
						if (part.toolCallId) requests.set(part.toolCallId, path);
						continue;
					}
					addPdfAccess(pending, part.output, crop, stale.has(part.resultId ?? ""));
				} else if (part.type === "tool-read" && part.state === "output-available" && part.result?.isError === false) {
					const received = typeof part.output === "string" ? part.output.trim() : part.result.content.some(block => block.type === "image");
					pending.push({ path, reportId: readReportId(part), warning: received ? undefined : "Kein lesbarer Inhalt erhalten" });
				} else continue;
				anchor = part;
			} else if ((part.type === "text" && part.text?.trim()) || part.type === "tool-problem" || part.type === "tool-conclude" || part.pluginProblem) {
				if (pending.length) anchor = part;
			} else if (part.pluginQuestion || (part.type.startsWith("tool-") && (QUESTION_TOOLS as readonly string[]).includes(part.type.slice(5)))) {
				anchor ??= part;
				flush();
			}
		}
	}
	flush();
	return byPart;
}

// The original transcript owns the report. Never pass model-provided paths
// to the OS, resolve a different edition, or jump into another session.
function revealReport(button: HTMLElement, id: string) {
	const root = button.closest("[data-session-find-root]");
	const matches = root?.querySelectorAll<HTMLDetailsElement>(`details[data-read-report="${CSS.escape(id)}"]`);
	if (matches?.length !== 1) return;
	const report = matches[0]!;
	report.open = true;
	const summary = report.querySelector("summary");
	summary?.focus({ preventScroll: true });
	summary?.scrollIntoView({ block: "center" });
}

function AccessRow({ access }: { access: Access }) {
	const { label, path, reportId, pdf, warning, annotation, direct } = access;
	const name = label || filePathLabel(path);
	const read = pdf?.pagesRead ?? [];
	const readSet = new Set(read);
	const snippets = pdf?.pagesConsulted?.filter(page => !readSet.has(page));
	return <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
		{reportId
			? <button type="button" className="cursor-pointer break-all text-left text-foreground hover:underline"
				title={`Zum gespeicherten Lesebericht · ${path}`} onClick={event => revealReport(event.currentTarget, reportId)}>
				{name}<ArrowUpRightIcon aria-hidden="true" className="ml-1 inline size-3.5" />
			</button>
			: <span className="break-all" title={path}>{name}</span>}
		{read.length > 0 && <span>PDF S. {pages(read)}</span>}
		{!!pdf?.coverage?.noText?.length && <span>Kein durchsuchbarer Text auf S. {pages(pdf.coverage.noText)}</span>}
		{!!pdf?.coverage?.partial.length && <span>Text gekürzt auf S. {pages(pdf.coverage.partial)}</span>}
		{!!snippets?.length && <span>{pdf?.pagesRead ? "Nur Suchtreffer" : "Abgefragt"} S. {pages(snippets)}</span>}
		{annotation && <span>{annotation.page ? `PDF S. ${annotation.page} · ${annotation.crop ? "Ausschnitt" : "Seitenbild"}` : "Bild"} annotiert</span>}
		{direct ? <DirectPages reads={direct} /> : !pdf && !warning && !annotation && <span>Dateiauszug abgerufen</span>}
	</li>;
}

function DirectPages({ reads }: { reads: NonNullable<Access["direct"]> }) {
	const coverage = reads.map(read => read.coverage);
	const received = new Set(reads.flatMap(read => read.pagesRead));
	const text = coverage.flatMap(c => c.text.filter(page => !c.partial.includes(page)));
	const full = coverage.flatMap(c => c.visual.filter(page => !c.cropped?.includes(page)));
	const deferred = reads.flatMap(read => read.coverage.deferred?.filter(page =>
		!reads.some(other => read.region === other.region &&
			(other.coverage.visual.includes(page) || other.coverage.missingVisual.includes(page)))) ?? []);
	const hits = reads.flatMap(read => read.pagesConsulted).filter(page => !received.has(page));
	return <>
		<span>Stand {reads[0]!.edition}</span>
		{reads.some(read => read.action === "info") && <span>Übersicht · {coverage[0]!.total} Seiten</span>}
		{reads.some(read => read.action === "search" && !read.pagesConsulted.length && read.coverage.noText?.length !== read.coverage.total) && <span>Textsuche ohne Treffer</span>}
		{([
			["Text", text], ["Text gekürzt", coverage.flatMap(c => c.partial).filter(page => !text.includes(page))],
			["Typst", coverage.flatMap(c => c.typst)], ["Seitenbild", full],
			["Ausschnitt", coverage.flatMap(c => c.cropped ?? [])], ["Nur Suchtreffer", hits],
			["Bild zurückgestellt", deferred], ["Kein durchsuchbarer Text auf", coverage.flatMap(c => c.noText ?? [])],
		] as const).map(([label, numbers]) => numbers.length > 0 && <span key={label}>{label} S. {pages(numbers)}</span>)}
	</>;
}

export function ReadWarnings({ accesses }: { accesses?: Access[] }) {
	return accesses?.map(({ path, label, warning, direct }, index) => {
		const notice = warning ?? (direct && missingImages(direct));
		return notice && <div key={index} className="mt-2 flex items-start gap-2 font-ui text-xs text-foreground">
			<TriangleAlertIcon aria-label="Hinweis" className="size-3.5 shrink-0 text-warning" />
			<span className="break-words">{label || filePathLabel(path)} · {notice}</span>
		</div>;
	});
}

export function ReadEvidence({ accesses }: { accesses: Access[] }) {
	return <div className="mt-2 space-y-1.5 font-ui text-xs text-muted-foreground" data-testid="read-evidence">
		<ReadWarnings accesses={accesses} />
		<details>
			<TranscriptSummary title="Welche Dateien und PDF-Seiten wurden für diese Antwort abgerufen?">
				<TranscriptChevron /> Quellenzugriffe · {accesses.reduce((count, access) => count + (access.direct?.length ?? 1), 0)}
			</TranscriptSummary>
			<ul className="ml-5 mt-2 space-y-1.5">{accesses.map((access, index) => <AccessRow key={index} access={access} />)}</ul>
		</details>
	</div>;
}
