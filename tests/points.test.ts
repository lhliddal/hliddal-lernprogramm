import { deepEqual, throws } from "node:assert/strict";
import { test } from "node:test";
import { sumPoints } from "../src/core/points.ts";

test("separates unresolved awards, confirmed zero and missing items from the subtotal", () => {
	const items = [
		{ item: "a", points: 0, max: 1 },
		{ item: "b", max: 0.75, note: "Two marks" },
		{ item: "Diagram", points: 0.5, max: 1 },
	];
	deepEqual(sumPoints({ items, total: 3 }), { earned: 0.5, possible: 3, open: ["b"], unassigned: 0.25 });
	throws(() => sumPoints({ items: [...items, items[1]!] }), /repeated/);
	throws(() => sumPoints({ items, total: 2 }), /exceed/);
	throws(() => sumPoints({ items: [{ item: "a", points: 2, max: 1 }] }), /exceeds/);
});
