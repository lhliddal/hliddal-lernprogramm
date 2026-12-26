import { setTimeout as wait } from "node:timers/promises";
import { digest } from "../subjects.ts";
import { runSubmitAgent, SubmissionError } from "./submit-agent.ts";

export type ReviewCheckpoint = { key: string; result: unknown; model?: string; verification?: boolean }[];
export class ReviewInputChanged extends Error {}
export class ReviewSectionError extends Error {}

export interface ReviewProgress {
	completed?: ReviewCheckpoint;
	onCheckpoint?: (done?: number) => void;
	onRetry?: (message: string) => void;
}

const submissionProblems = {
	length: "Die Modellantwort wurde am Ausgabelimit abgeschnitten.",
	validation: "Die Abgabe verletzte die Prüfregeln für diesen Abschnitt.",
	schema: "Die Abgabe hatte ein ungültiges Datenformat.",
	turns: "Das Modell hat alle Schritte für die Suche verbraucht, ohne die Prüfung einzureichen.",
	missing: "Das Modell hat keine strukturierte Prüfung eingereicht.",
};

// Never forward provider text, tool arguments or excerpts to logs or the UI.
export function reviewProblem(error: unknown) {
	if (error instanceof SubmissionError) return { text: submissionProblems[error.reason], delay: 1000 };
	const raw = error instanceof Error ? error.message : "";
	if (/\b(401|403)\b|not signed in|unauthorized|forbidden|authentication|invalid.?api.?key/i.test(raw))
		return { text: "Der Anbieter verweigert den Zugriff. Prüfe die Anmeldung." };
	if (/context.?length|maximum context|too many tokens|prompt is too long/i.test(raw))
		return { text: "Der Abschnitt überschreitet das Kontextlimit des Modells." };
	if (/\b413\b|(?:request|payload|image).{0,30}too large|too many images|image dimensions exceed/i.test(raw))
		return { text: "Der Anbieter lehnt die Grösse der Anfrage oder der Seitenbilder ab." };
	if (/quota|usage limit|hit your (?:\w+ )?limit|(?:weekly|session|plan) limit|insufficient credits|billing/i.test(raw))
		return { text: "Kontingent beim Anbieter ausgeschöpft. Prüfe dein Nutzungslimit." };
	if (/\b429\b|rate.?limit/i.test(raw))
		return { text: "Nutzungslimit beim Anbieter erreicht.", delay: 15000 };
	if (/claude CLI (?:not found|failed to start)/i.test(raw))
		return { text: "Claude Code konnte nicht gestartet werden. Prüfe die Installation." };
	if (/model refused to complete/i.test(raw))
		return { text: "Das Modell hat die Bearbeitung dieses Abschnitts abgelehnt." };
	if (/claude CLI (?:finished without streaming|ended the message without|emitted malformed stream|stdin closed early)/i.test(raw))
		return { text: "Claude Code hat die Antwort unvollständig übertragen.", delay: 2000 };
	if (/timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|network|fetch failed|EAI_AGAIN/i.test(raw))
		return { text: "Zeitüberschreitung oder Verbindungsfehler beim Modellaufruf.", delay: 2000 };
	if (/\b(408|500|502|503|504|529)\b|overloaded|temporarily unavailable/i.test(raw))
		return { text: "Der Modelldienst ist vorübergehend nicht verfügbar.", delay: 3000 };
	return { text: "Unbekannter Fehler beim Modellaufruf." };
}

export async function reviewSection<T>(progress: ReviewProgress, index: number, section: string,
	input: Parameters<typeof runSubmitAgent<T>>[0],
	{ resetSearch, progressAfter }: { resetSearch?: () => void; progressAfter?: (saved: ReviewCheckpoint) => number } = {}) {
	const { completed } = progress;
	const { engine, signal, toolName } = input;
	// Identical work is reusable across model switches. A changed prompt,
	// schema or evidence still invalidates the response.
	const key = digest(JSON.stringify([toolName, input.parameters, input.systemPrompt, input.prompt]));
	const previous = completed?.[index];
	if (previous) {
		if (previous.key !== key) throw new ReviewInputChanged();
		return previous.result as T;
	}
	let result: T;
	let correction = "";
	for (let attempt = 1; ; attempt++) {
		signal?.throwIfAborted();
		let calls = 0, tokens = 0, cached = 0;
		try {
			result = await runSubmitAgent<T>({
				...input, systemPrompt: input.systemPrompt + correction,
				onStep(usage, ...args) {
					calls++;
					tokens += usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
					cached += usage.cacheRead;
					input.onStep(usage, ...args);
				},
			});
			break;
		} catch (error) {
			signal?.throwIfAborted();
			if (error instanceof Error && error.name === "AbortError") throw error;
			const { text, delay } = reviewProblem(error);
			const detail = calls ? "" : " Keine Verbrauchsdaten für diesen Versuch erhalten.";
			const message = section + (delay ? " · Versuch " + attempt + " von 3" : "") + ". " + text + detail;
			console.warn("[graph-review]", message);
			if (!delay || attempt === 3) throw new ReviewSectionError(message);
			const ms = delay * 3 ** (attempt - 1);
			progress.onRetry?.(message + " Automatischer Neuversuch nach " + ms / 1000 + " s Wartezeit.");
			await wait(ms, undefined, { signal });
			if (error instanceof SubmissionError) {
				correction = "\n" + text + " Bündle Suchanfragen. Reiche das Ergebnis knapp und vollständig mit " + toolName + " ein.";
			}
			resetSearch?.();
		} finally {
			const images = typeof input.prompt === "string" ? 0 : input.prompt.filter(p => p.type === "image").length;
			console.info("[graph-review]", section, { attempt, calls, images, tokens, cached });
		}
	}
	signal?.throwIfAborted();
	if (completed) {
		completed[index] = { key, result, model: engine && engine.model.provider + ":" + engine.model.id, verification: toolName === "verify_review" };
		progress.onCheckpoint?.(progressAfter?.(completed));
	}
	return result;
}
