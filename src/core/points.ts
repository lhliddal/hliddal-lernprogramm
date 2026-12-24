import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

export const SUM_POINTS_TOOL = "sum_points";
export const pointsInput = Type.Object({
	items: Type.Array(Type.Object({
		item: Type.String({ minLength: 1 }),
		max: Type.Number({ minimum: 0 }),
		points: Type.Optional(Type.Number({ description: "Confirmed award, including 0. Omit if unclear." })),
		note: Type.Optional(Type.String({ description: "Source page, observed work or reason for uncertainty." })),
	}), { minItems: 1 }),
	total: Type.Optional(Type.Number({ minimum: 0, description: "Published maximum, if known." })),
});
const pointsResult = Type.Object({
	earned: Type.Number(), possible: Type.Number(), open: Type.Array(Type.String()), unassigned: Type.Optional(Type.Number()),
});
export type PointsInput = Static<typeof pointsInput>;
export type PointsResult = Static<typeof pointsResult>;
export const isPointsInput = (input: unknown): input is PointsInput => Value.Check(pointsInput, input);
export const isPointsResult = (result: unknown): result is PointsResult => Value.Check(pointsResult, result);

/** The transcript retains the individual awards. Missing entries never
 * silently become zero, and this calculation makes no grading decisions. */
export function sumPoints({ items, total }: PointsInput): PointsResult {
	const seen = new Set<string>();
	const open: string[] = [];
	let earned = 0, possible = 0;
	for (const { item, max, points } of items) {
		const label = item.trim();
		if (!label || seen.has(label)) throw new Error("Missing or repeated item: " + label);
		seen.add(label);
		if (points === undefined) open.push(label);
		else if (points > max) throw new Error("Award exceeds maximum for " + label);
		else earned += points;
		possible += max;
	}
	// Strip floating-point noise only after summing the original awards.
	possible = Number(possible.toPrecision(14));
	if (total !== undefined && possible > total) throw new Error("Item maxima exceed the published total.");
	const result = { earned: Number(earned.toPrecision(14)), possible: total ?? possible, open };
	return total !== undefined && total > possible
		? { ...result, unassigned: Number((total - possible).toPrecision(14)) }
		: result;
}
