import { createHash } from "node:crypto";
import { MIN_CLUSTER_SIZE } from "./clusters.ts";
import { RELATIONS, type Cluster, type GraphChain } from "./contracts/graph.ts";
import { canonicalRelation, chainKey, getGraph, simplifyChains, type DerivedGraph, type ProjectedRelation } from "./graph-ledgers.ts";
import { cleanName, nodeSubjects, topicId, topicPath } from "./graph-topics.ts";
import { partId, type ReviewOperation, type ReviewRun, type ReviewSuggestion } from "./graph-review-types.ts";

/** Based on the approved ids, even if a later review merges one of them. */
export function inferredChainId(runId: string, operation: Extract<ReviewOperation, { kind: "derive" }>): string {
	const key = JSON.stringify([runId, [...operation.premises].sort(), operation.conclusion]);
	return "arg_" + createHash("sha256").update(key).digest("hex").slice(0, 20);
}

/** Use the same guards for preview, application and replay against newer source data. */
function reviewState(graph: DerivedGraph) {
	const nodes = new Map(graph.nodes.map(node => [node.id, node]));
	const ids = new Set(nodes.keys());
	const redirects = new Map<string, string>();
	const resolve = (id: string) => {
		while (redirects.has(id)) id = redirects.get(id)!;
		return id;
	};
	let chains = [...graph.chains];
	const links = new Map<string, ProjectedRelation>();
	function setLink({ from, to, relation, reason, inferred }: ProjectedRelation, remove = false) {
		from = resolve(from);
		to = resolve(to);
		if (!ids.has(from) || !ids.has(to) || from === to || !RELATIONS.includes(relation)) return false;
		[from, relation, to] = canonicalRelation({ from, relation, to });
		const key = JSON.stringify([from, relation, to]);
		if (remove) return links.delete(key);
		if (links.has(key)) return false;
		if (relation === "Detail von" || relation === "Inhalt von") {
			// A method can have details and inline examples. A detail can
			// only have inline examples. Neither may have two owners.
			for (const edge of links.values()) {
				if (edge.relation !== "Detail von" && edge.relation !== "Inhalt von") continue;
				if (edge.from === from ||
					(edge.from === to && (edge.relation === "Inhalt von" || relation === "Detail von")) ||
					(edge.to === from && (relation === "Inhalt von" || edge.relation === "Detail von"))) return false;
			}
		}
		links.set(key, { from, to, relation, ...(reason && { reason }), ...(inferred && { inferred }) });
		return true;
	}
	for (const link of graph.relations ?? []) setLink(link);
	const outgoing = new Map<string, GraphChain[]>();
	function index(chain: GraphChain) {
		for (const premise of chain.premises) {
			const list = outgoing.get(premise);
			if (list) list.push(chain);
			else outgoing.set(premise, [chain]);
		}
	}
	chains.forEach(index);

	// Any path matters for cycle detection. A proof, however, requires ALL
	// premises of each intermediate step, including the final one.
	function reaches(start: string[], targets: string[], mode: "path" | "proof") {
		const seen = new Set(start);
		for (const id of seen) {
			for (const { premises, conclusion } of outgoing.get(id) ?? []) {
				if (seen.has(conclusion)) continue;
				if (mode === "proof" && !premises.every(p => seen.has(p))) continue;
				if (targets.includes(conclusion)) return true;
				seen.add(conclusion);
			}
		}
		return false;
	}

	function connected(id: string) {
		return outgoing.has(id) || chains.some(c => c.conclusion === id) ||
			[...links.values()].some(e => e.from === id || e.to === id);
	}

	// Only build this index when a review supplies a missing passage.
	// Respect hidden statements too. A later source may already supply it.
	let known: Set<string> | undefined;
	function apply(op: ReviewOperation, run: Pick<ReviewRun, "id" | "createdAt">): boolean {
		if (op.kind === "foundation") {
			// A quoted passage belongs only to its verified source. Later aliases
			// on the anchor cannot keep it alive after that source disappears.
			const anchor = nodes.get(op.id);
			const id = partId(run.id, op.id, "basis");
			const name = cleanName(op.name);
			if (!name || !anchor || !ids.has(op.id) || op.id.startsWith("part_") || nodes.has(id) ||
				!anchor.provenance.some(p => p.chatId === op.source.chatId && p.messageId === op.source.messageId) ||
				!op.dependents.includes(op.id) || !op.statement.trim()) return false;
			const statement = normalize(op.statement);
			known ??= new Set([...nodes.values()].flatMap(n => [n.statement, ...n.aliases].map(normalize)));
			if (known.has(statement)) return false;
			known.add(statement);
			nodes.set(id, { id, name, statement: op.statement, createdAt: run.createdAt, aliases: [], provenance: [op.source] });
			ids.add(id);
			for (const to of op.dependents) setLink({ from: id, relation: "Voraussetzung für", to, inferred: true });
			return true;
		}
		if (op.kind === "hide" || op.kind === "split") {
			const node = nodes.get(op.id);
			if (!node || !ids.has(op.id)) return false;
			if (op.kind === "split") {
				// Never attach an old inference to just one fragment of its premise.
				if (!canSplit(graph, op) || [...redirects.values()].includes(op.id) || connected(op.id)) return false;
				for (const [i, part] of op.parts.entries()) {
					const id = partId(run.id, op.id, i);
					known?.add(normalize(part.statement));
					nodes.set(id, { ...node, id, name: part.name, statement: part.statement, aliases: [] });
					ids.add(id);
				}
			} else {
				chains = chains.filter(c => c.conclusion !== op.id && !c.premises.includes(op.id));
				outgoing.clear();
				chains.forEach(index);
				for (const [key, link] of links) if (link.from === op.id || link.to === op.id) links.delete(key);
			}
			ids.delete(op.id);
			return true;
		}
		if (op.kind === "link" || op.kind === "unlink") return setLink(op, op.kind === "unlink");
		if (op.kind === "remove") {
			const key = chainKey(op.premises.map(resolve), resolve(op.conclusion));
			const kept = chains.filter(c => chainKey(c.premises, c.conclusion) !== key);
			if (kept.length === chains.length) return false;
			chains = kept;
			outgoing.clear();
			chains.forEach(index);
			return true;
		}
		if (op?.kind === "merge") {
			const { from, into } = op;
			if (!ids.has(from) || !ids.has(into) || from === into) return false;
			if (reaches([from], [into], "path") || reaches([into], [from], "path")) return false;
			// A merge cannot silently turn a reviewed joint inference into a
			// claim that one of those premises suffices on its own.
			if (outgoing.get(from)?.some(c => c.inferred && c.premises.includes(into))) return false;
			if (op.combine) {
				// The expanded method still contains the detail as a premise. A proof
				// of just the detail cannot establish the whole method, however.
				if (chains.some(c => c.conclusion === from) ||
					outgoing.get(from)?.some(c => c.premises.includes(into))) return false;
				// Only the internal association disappears. Never transfer an
				// independent relation of the detail to the broader concept.
				for (const link of links.values()) {
					if ((link.from === from && link.to !== into) || (link.to === from && link.from !== into)) return false;
				}
				const target = nodes.get(into)!;
				nodes.set(into, { ...target, statement: target.statement + "\n\n" + nodes.get(from)!.statement });
			}
			ids.delete(from);
			redirects.set(from, into);
			const previous = [...links.values()];
			links.clear();
			for (const link of previous) setLink(link);
			outgoing.clear();
			chains = chains.map(chain => {
				if (chain.conclusion === from) return { ...chain, conclusion: into };
				if (!chain.premises.includes(from)) return chain;
				return { ...chain, premises: [...new Set(chain.premises.map(resolve))] };
			});
			chains.forEach(index);
			return true;
		}
		if (op?.kind !== "derive" || !Array.isArray(op.premises) || !op.premises.length) return false;
		const premises = op.premises.map(resolve);
		if (new Set(premises).size !== premises.length) return false;
		const conclusion = resolve(op.conclusion);
		if (!ids.has(conclusion) || premises.some(p => !ids.has(p) || p === conclusion)) return false;
		if (reaches([conclusion], premises, "path") || reaches(premises, [conclusion], "proof")) return false;
		const chain: GraphChain = {
			id: inferredChainId(run.id, op), premises, conclusion,
			createdAt: run.createdAt, inferred: true, provenance: [],
		};
		chains.push(chain);
		index(chain);
		return true;
	}

	function project(): DerivedGraph {
		const retained = [...nodes.values()].filter(node => ids.has(node.id));
		if (!redirects.size) return { nodes: retained, chains };
		// Native union keeps the first statement and source id. Place retained
		// nodes and original arguments first, then fold in their duplicates.
		const folded = [...nodes.values()].filter(n => redirects.has(n.id) && ids.has(resolve(n.id)));
		const aliases = folded.map(node => ({ ...node, id: resolve(node.id) }));
		const merged = getGraph({ readNodes: () => retained.concat(aliases), readChains: () => chains });
		const byId = new Map(merged.nodes.map(node => [node.id, node]));
		for (const node of folded) {
			const target = byId.get(resolve(node.id))!;
			target.mergedIds = [...(target.mergedIds ?? []), node.id, ...(node.mergedIds ?? [])];
		}
		// Inferred links must never suppress a source-backed argument.
		const originals = simplifyChains(merged.chains.filter(chain => !chain.inferred));
		return { nodes: merged.nodes, chains: originals.concat(merged.chains.filter(chain => chain.inferred)) };
	}
	return { apply, project, ids, links, connected };
}

export function projectReviews(graph: DerivedGraph, runs: readonly ReviewRun[]): DerivedGraph {
	if (!runs.length) return graph;
	const state = reviewState(graph);
	const names = new Map<string, string>();
	for (const run of runs) for (const op of run.operations) {
		if (op.kind === "rename") names.set(op.id, op.name);
		else if (op.kind !== "assign") state.apply(op, run);
	}
	const projected = state.project();
	if (state.links.size) projected.relations = [...state.links.values()];
	if (!names.size) return projected;
	// Keep the original term searchable. The raw names and aliases used by
	// the extraction pipeline stay exactly as they were.
	const nodes = projected.nodes.map(node => {
		const name = names.get(node.id);
		if (!name || name === node.name) return node;
		return { ...node, name, aliases: [...new Set([...node.aliases, node.name])] };
	});
	return { ...projected, nodes };
}

const normalize = (s: string) => s.trim().replace(/\s+/gu, " ");

// Only lossless, independent statements can be separated without rewriting the lesson.
function canSplit(graph: DerivedGraph, op: Extract<ReviewOperation, { kind: "split" }>) {
	const node = graph.nodes.find(n => n.id === op.id);
	if (!node || node.mergedIds?.length || op.id.startsWith("part_") || op.parts.length < 2) return false;
	return op.parts.every(p => cleanName(p.name) && p.statement.trim()) &&
		new Set(op.parts.map(p => normalize(p.name).toLowerCase())).size === op.parts.length &&
		normalize(op.parts.map(p => p.statement.trim()).join(" ")) === normalize(node.statement);
}

export function validSuggestions(
	graph: DerivedGraph, suggestions: readonly ReviewSuggestion[], clusters: readonly Cluster[] = [],
	sourceSubjects: Readonly<Record<string, string>> = {}, subjectIds = new Set(Object.values(sourceSubjects)),
): ReviewSuggestion[] {
	const state = reviewState(graph);
	const accepted: ReviewSuggestion[] = [];
	const labels = new Map(graph.nodes.map(n => [n.id, n.name]));
	const regions = new Map(clusters.map(c => [c.id, c]));
	const subjects = new Map(graph.nodes.map(n => [n.id, nodeSubjects(n, sourceSubjects)]));
	const groups = new Map<string, Extract<ReviewSuggestion, { kind: "group" }>>();
	const grouped = clusters.filter(c => c.topic);
	const target = new Map<string, Map<string | undefined, string | null>>();
	const fits = (id: string, subject?: string) => {
		const options = subjects.get(id);
		return options && (subject ? options.includes(subject) : options.length <= 1);
	};
	const sources = new Set(graph.nodes.flatMap(n => n.provenance.map(p => p.chatId)));
	const seen = new Set<string>();
	// Remove the exact reviewed edge before merging its endpoints. Then
	// resolve identities so a discarded node cannot rename its survivor.
	const order = (op: ReviewSuggestion) => op?.kind === "remove" || op?.kind === "unlink" ? 0 : op?.kind === "merge" ? 1 : 2;
	// Two batches may have reviewed the same pair from opposite sides.
	const directional = new Set(suggestions.flatMap(op =>
		op.kind === "link" && op.relation !== "Analogie zu" && op.relation !== "Gegensatz zu"
			? [JSON.stringify([op.from, op.relation, op.to])] : []));
	const ordered = [...suggestions].sort((a, b) => order(a) - order(b));
	for (const op of ordered) {
		if (typeof op?.reason !== "string" || !op.reason.trim()) continue;
		const meta = { reason: op.reason.trim(), ...(op.clear === true && { clear: true }) };
		if (op.kind === "assign") {
			if (!sources.has(op.id) || !subjectIds.has(op.subject) || sourceSubjects[op.id] === op.subject || seen.has("source:" + op.id)) continue;
			seen.add("source:" + op.id);
			accepted.push({ kind: "assign", id: op.id, subject: op.subject, reason: meta.reason });
			continue;
		}
		if (op.kind === "hide" || op.kind === "split") {
			if (!state.ids.has(op.id) || seen.has("content:" + op.id)) continue;
			if (op.kind === "split" && (!canSplit(graph, op) || state.connected(op.id))) continue;
			seen.add("content:" + op.id);
			// Removing content or changing the unit of knowledge requires a preview.
			accepted.push(op.kind === "hide" ? { kind: "hide", id: op.id, reason: meta.reason } :
				{ kind: "split", id: op.id, parts: op.parts.map(p => ({ name: cleanName(p.name)!, statement: p.statement.trim() })), reason: meta.reason });
			continue;
		}
		if (op.kind === "ungroup") {
			const key = (id: string) => JSON.stringify(["detach", op.subjectId, id]);
			const members = [...new Set(op.members)].filter(id => fits(id, op.subjectId) && state.ids.has(id) && !seen.has(key(id)) &&
				grouped.some(c => (!op.subjectId || c.subjectId === op.subjectId) && c.members.includes(id)));
			for (const id of members) seen.add(key(id));
			if (members.length) accepted.push({ kind: "ungroup", ...(op.subjectId && { subjectId: op.subjectId }), members, ...meta });
			continue;
		}
		if (op.kind === "group") {
			const path = topicPath(op.name, op.parent);
			if (!path) continue;
			const { name, parent } = path;
			if (!Array.isArray(op.members) || !op.members.length) continue;
			const subject = op.subjectId ?? subjects.get(op.members[0]!)?.[0];
			if (op.members.some(id => !labels.has(id) || !fits(id, op.subjectId) || (!op.subjectId && subjects.get(id)?.[0] !== subject))) continue;
			const id = topicId(subject, name, parent);
			// A topic can span batches. Combine the proposed changes into one
			// decision and leave conflicting assignments open.
			if (!groups.has(id)) groups.set(id, { kind: "group", ...(op.subjectId && { subjectId: op.subjectId }), name, ...(parent && { parent }), members: [], ...meta });
			else if (!op.clear) delete groups.get(id)!.clear;
			if (op.subjectId) groups.get(id)!.subjectId = op.subjectId;
			for (const member of op.members) {
				if (!state.ids.has(member)) continue;
				if (!target.has(member)) target.set(member, new Map());
				const paths = target.get(member)!;
				paths.set(subject, paths.has(subject) && paths.get(subject) !== id ? null : id);
			}
			continue;
		}
		if (op.kind === "rename" || op.kind === "title") {
			const key = op.kind + ":" + op.id;
			const name = cleanName(op.name);
			if (seen.has(key) || !name) continue;
			if (op.kind === "rename") {
				if (!state.ids.has(op.id) || labels.get(op.id) === name) continue;
			} else {
				const region = regions.get(op.id);
				if (!region || region.topic || region.label === name || region.subjectTitle === name) continue;
			}
			seen.add(key);
			accepted.push({ kind: op.kind, id: op.id, name, ...meta });
			continue;
		}
		if (op.kind === "link") {
			const inverse = JSON.stringify([op.to, op.relation, op.from]);
			if (directional.has(inverse) || state.links.has(inverse)) continue;
		}
		if (op.kind === "foundation" && op.dependents.some(id => !state.ids.has(id))) continue;
		if (op.kind === "merge" && op.combine && JSON.stringify(subjects.get(op.from)) !== JSON.stringify(subjects.get(op.into))) continue;
		if (!state.apply(op, { id: "preview", createdAt: "" })) continue;
		if (op.kind === "foundation") {
			accepted.push({ ...op, ...meta });
		} else if (op.kind === "link" || op.kind === "unlink") {
			accepted.push({ kind: op.kind, from: op.from, to: op.to, relation: op.relation,
				...(op.relation === "Detail von" || op.relation === "Inhalt von" ? { reason: meta.reason } : meta) });
		} else if (op.kind === "merge") {
			accepted.push({ kind: op.kind, from: op.from, into: op.into,
				...(op.combine ? { combine: true, reason: meta.reason } : meta) });
		} else if (op.kind === "derive" || op.kind === "remove") {
			accepted.push({ kind: op.kind, premises: op.premises, conclusion: op.conclusion, ...meta });
		}
	}
	for (const [member, paths] of target) for (const id of paths.values()) if (id) groups.get(id)!.members.push(member);
	const moving = new Set<string>();
	const moveKey = (id: string, subject?: string) => JSON.stringify([subject ?? subjects.get(id)?.[0], id]);
	for (const [id, group] of groups) {
		if (!group.members.length) continue;
		const existing = regions.get(id);
		if (existing) {
			const current = new Set(existing.members);
			group.members = group.members.filter(member => !current.has(member));
			if (!group.members.length) continue;
		} else if (group.members.length < MIN_CLUSTER_SIZE) {
			// Small surviving topics must still be movable as a whole.
			const prior = grouped.find(c => (!group.subjectId || c.subjectId === group.subjectId) && c.members.includes(group.members[0]!));
			if (!prior || !prior.members.every(id => !state.ids.has(id) || group.members.includes(id))) continue;
		}
		for (const member of group.members) moving.add(moveKey(member, group.subjectId));
		accepted.push(group);
	}
	// A proposed link or merge takes precedence over discarding a fragment.
	const retained = new Set(accepted.flatMap(op => {
		if (op.kind === "merge") return [op.into];
		if (op.kind === "foundation") return op.dependents;
		if (op.kind === "link") return [op.from, op.to];
		if (op.kind === "derive") return [...op.premises, op.conclusion];
		return [];
	}));
	return accepted.filter(op => {
		if (op.kind === "hide" || op.kind === "split") return !retained.has(op.id);
		if (op.kind === "ungroup") return !op.members.some(id => moving.has(moveKey(id, op.subjectId)));
		return op.kind !== "title" ||
			regions.get(op.id)!.members.filter(id => state.ids.has(id) && !moving.has(moveKey(id, regions.get(op.id)?.subjectId))).length >= MIN_CLUSTER_SIZE;
	});
}
