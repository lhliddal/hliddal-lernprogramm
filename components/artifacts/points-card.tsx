"use client";

import { isPointsInput, isPointsResult, type ArtifactPartProps } from "@/src/core";
import { TranscriptChevron, TranscriptSummary } from "../transcript-entry";

export function PointsCard({ part }: ArtifactPartProps) {
	const { input, output } = part;
	if (!isPointsInput(input) || !isPointsResult(output)) return null;
	const { earned, possible, open, unassigned } = output;
	const notes = input.items.some(item => item.note);
	return <details className="text-xs text-muted-foreground" data-testid="points-card">
		<TranscriptSummary className="flex-wrap" title="Punkte je Aufgabe anzeigen">
			<TranscriptChevron />
			<span className="font-medium">{open.length || unassigned ? "Zwischensumme" : "Punktesumme"} · {earned} / {possible}</span>
			{open.length > 0 && <span>· {open.length} offen</span>}
			{!!unassigned && <span>· {unassigned} P. nicht zugeordnet</span>}
		</TranscriptSummary>
		<table className="mt-2 text-left tabular-nums [&_th]:font-medium [&_td]:align-top [&_tr>*]:px-2 [&_tr>*]:py-1">
			<thead><tr><th>Aufgabe</th><th>Punkte</th>{notes && <th>Hinweis</th>}</tr></thead>
			<tbody>{input.items.map(({ item, points, max, note }) =>
				<tr key={item} className="border-t border-border/50">
					<th scope="row" className="align-top wrap-anywhere">{item}</th>
					<td className="whitespace-nowrap text-foreground">{points ?? "offen"} / {max}</td>
					{notes && <td className="wrap-anywhere">{note}</td>}
				</tr>)}</tbody>
		</table>
	</details>;
}
