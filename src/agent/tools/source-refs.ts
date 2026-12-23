import { join, relative, sep } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { isWithin } from "./file-access.ts";
import { resolveSourcePath } from "./fs-shared.ts";

export type SourceRef = { path: string; folder: true } | { path: string; folder: false; edition: string };
export type SourceRefs = ReadonlyMap<string, SourceRef>;

export function sourcePath(raw: string, refs: SourceRefs): string {
	if (!raw.startsWith("@")) return raw;
	const [key, ...parts] = raw.split("/");
	const entry = refs.get(key!);
	if (!entry) throw new Error(`Unknown source ${key}. Available: ${[...refs.keys()].join(", ")}`);
	if (!parts.length) return entry.path;
	if (!entry.folder || parts.some(p => p === ".." || p.includes("\\"))) throw new Error(`Invalid source path: ${raw}`);
	const file = resolveSourcePath(join(entry.path, ...parts));
	if (!isWithin(file, entry.path))
		throw new Error(`Path outside ${key}`);
	return file;
}

// Keep the lookup local to the call, outside the model's JSON arguments.
// A default search can also rediscover a registered document or directory.
const searchRefs = Symbol("searchRefs");
export function resultPath(input: { path?: string; [searchRefs]?: SourceRefs }, absolute: string): string {
	const refs = input[searchRefs];
	if (!refs) return absolute;
	let best = absolute;
	let depth = 0;
	for (const [name, entry] of refs) {
		if (entry.path === absolute) return name;
		if (entry.folder && entry.path.length > depth && isWithin(absolute, entry.path)) {
			best = name + "/" + relative(entry.path, absolute).split(sep).join("/");
			depth = entry.path.length;
		}
	}
	return best;
}

export function bindSourcePaths(tool: AgentTool<any>, refs: SourceRefs): AgentTool<any> {
	if (!["pdf", "read", "show_image", "ls", "find", "grep", "visual"].includes(tool.name)) return tool;
	return {
		...tool,
		async execute(id, args, signal, update) {
			const input = { ...args };
			if (["ls", "find", "grep"].includes(tool.name)) input[searchRefs] = refs;
			if (input.path) input.path = sourcePath(input.path, refs);
			if (input.pdf) input.pdf = { ...input.pdf, path: sourcePath(input.pdf.path, refs) };
			if (input.image) input.image = sourcePath(input.image, refs);
			return tool.execute(id, input, signal, update);
		},
	};
}
