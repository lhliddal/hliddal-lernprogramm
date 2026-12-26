import type { GraphSnapshot, Position } from "./contracts/graph.ts";
import { graphHierarchy, type GraphCombo } from "./graph-hierarchy.ts";

type LayoutInput = Pick<GraphSnapshot, "nodes" | "edges" | "clusters" | "impLinks">;
type Body = { _original: { size: number[] } };
const diameter = (id: string) => id.startsWith("arg_") ? 14 : 32;

/** Reuse the ledger on ordinary opens. Only new maps, new subjects or
 * an explicit regroup need the engine. Pan, focus and filtering never run it. */
export async function graphLayout(
	graph: LayoutInput, previous?: ReadonlyMap<string, Position>,
): Promise<Map<string, Position>> {
	const positions = new Map<string, Position>();
	for (const { id } of graph.nodes) {
		const p = previous?.get(id);
		if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) positions.set(id, { x: p.x, y: p.y });
	}
	if (positions.size === graph.nodes.length) return positions;

	const { combos, membership } = graphHierarchy(graph.clusters);
	// Junctions join the conclusion's topic. The original premise arrows
	// still pull on this topic from across the hierarchy.
	for (const { id, conclusion } of graph.impLinks) {
		const group = membership.get(conclusion);
		if (group) membership.set(id, group);
	}
	if (positions.size) {
		// A newly imported subject has no local anchors. Give that island
		// its own layout, retaining every existing point on the old map.
		const fresh = new Set(combos.filter(c => c.data.kind === "subject" && !c.data.members.some(id => positions.has(id)))
			.flatMap(c => c.data.members));
		if (fresh.size) {
			for (const { id, conclusion } of graph.impLinks) if (fresh.has(conclusion)) fresh.add(id);
			const island = await graphLayout({
				nodes: graph.nodes.filter(n => fresh.has(n.id)),
				edges: graph.edges.filter(e => fresh.has(e.from) && fresh.has(e.to)),
				impLinks: graph.impLinks.filter(link => fresh.has(link.id)),
				clusters: graph.clusters.map(c => ({ ...c, members: c.members.filter(id => fresh.has(id)) })),
			});
			const a = bounds(positions), b = bounds(island);
			const beside = a.width < 1.5 * a.height;
			const dx = a.x - b.x + (beside ? (a.width + b.width) / 2 + 160 : 0);
			const dy = a.y - b.y + (beside ? 0 : (a.height + b.height) / 2 + 160);
			for (const [id, p] of island) if (!positions.has(id)) positions.set(id, { x: p.x + dx, y: p.y + dy });
			if (positions.size === graph.nodes.length) return positions;
		}
		return extend(graph, positions, combos, membership);
	}

	const { ComboCombinedLayout } = await import("@antv/layout");
	const layout = new ComboCombinedLayout({
		center: [0, 0],
		node: n => ({ isCombo: !!n.isCombo }),
		nodeSize: n => diameter(n.id),
		comboPadding: c => c?.kind === "subject" ? 90 : 20,
		// AntV projects connections onto siblings at each level. The same
		// finite force pass works for both statements and entire subjects
		// when the rest length follows the children's computed bounds.
		layout: id => ({
			type: "d3-force", center: false, preventOverlap: true,
			x: { x: 0, strength: 0.1 }, y: { y: 0, strength: id ? 0.12 : 0.35 },
			manyBody: { strength: -44 }, alphaDecay: 0.012, velocityDecay: 0.6,
			linkDistance: ({ source, target }: { source: Body; target: Body }) =>
				0.59 * (Math.max(...source._original.size) + Math.max(...target._original.size)),
		}),
	});
	try {
		await layout.execute({
			nodes: [
				...combos.map(c => ({ id: c.id, parentId: c.combo, kind: c.data.kind, isCombo: true })),
				...graph.nodes.map(({ id }) => ({ id, parentId: membership.get(id) })),
			],
			edges: graph.edges.map(e => ({ source: e.from, target: e.to })),
		});
		layout.forEachNode(({ id, isCombo, x, y }) => {
			if (!isCombo) positions.set(String(id), { x, y });
		});
	} finally {
		layout.destroy();
	}
	return positions;
}

function bounds(positions: Map<string, Position>) {
	let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
	for (const { x, y } of positions.values()) {
		left = Math.min(left, x);
		right = Math.max(right, x);
		top = Math.min(top, y);
		bottom = Math.max(bottom, y);
	}
	return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
}

function center(ids: string[], positions: Map<string, Position>) {
	let x = 0, y = 0, count = 0;
	for (const id of ids) {
		const p = positions.get(id);
		if (!p) continue;
		x += p.x;
		y += p.y;
		count++;
	}
	return count ? { x: x / count, y: y / count } : undefined;
}

/** Existing positions, including manual drags, stay exact. Grow connected
 * batches outwards from their saved neighbours, then place isolated members
 * at the closest available spot in their topic or its nearest known parent. */
function extend(
	graph: LayoutInput, positions: Map<string, Position>, combos: GraphCombo[], membership: Map<string, string>,
) {
	const parents = new Map(combos.map(c => [c.id, c.combo]));
	const homes = new Map<string, Position>();
	for (const { id, data } of combos) {
		const p = center(data.members, positions);
		if (p) homes.set(id, p);
	}
	const neighbours = new Map(graph.nodes.map(n => [n.id, [] as string[]]));
	for (const { from, to } of graph.edges) {
		if (membership.get(from) !== membership.get(to)) continue;
		neighbours.get(from)?.push(to);
		neighbours.get(to)?.push(from);
	}
	const remaining = new Set(graph.nodes.map(n => n.id).filter(id => !positions.has(id)).sort());
	const next = new Set<string>();
	const enqueue = (id: string) => {
		for (const neighbour of neighbours.get(id) ?? []) if (remaining.has(neighbour)) next.add(neighbour);
	};
	for (const id of positions.keys()) enqueue(id);
	const box = bounds(positions);
	let rim = box.x + box.width / 2 + 120;
	while (remaining.size) {
		const id = next.values().next().value ?? remaining.values().next().value!;
		remaining.delete(id);
		next.delete(id);
		const combo = membership.get(id);
		let home = combo;
		while (home && !homes.has(home)) home = parents.get(home);
		const origin = center(neighbours.get(id)!, positions) ?? (home ? homes.get(home) : undefined);
		const p = vacant(origin ?? { x: rim, y: box.y }, id, positions, membership);
		positions.set(id, p);
		if (!origin && combo) rim += 180;
		for (let group = combo; group && !homes.has(group); group = parents.get(group)) homes.set(group, p);
		enqueue(id);
	}
	return positions;
}

/** A golden-angle spiral avoids both a visible grid and a second simulation. */
function vacant(origin: Position, id: string, positions: Map<string, Position>, membership: Map<string, string>) {
	const group = membership.get(id);
	for (let i = 0; ; i++) {
		const r = 20 * Math.sqrt(i);
		const x = origin.x + r * Math.cos(i * 2.39996323);
		const y = origin.y + r * Math.sin(i * 2.39996323);
		let free = true;
		for (const [other, p] of positions) {
			if (Math.abs(x - p.x) >= 64 || Math.abs(y - p.y) >= 64) continue;
			const gap = membership.get(other) === group ? (diameter(id) + diameter(other)) / 2 : 64;
			if ((x - p.x) ** 2 + (y - p.y) ** 2 < gap ** 2) { free = false; break; }
		}
		if (free) return { x, y };
	}
}
