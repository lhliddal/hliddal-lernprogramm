import type { AgentTool } from "@earendil-works/pi-agent-core";

export type SourceRef = { path: string; edition: string };
export type SourceRefs = ReadonlyMap<string, SourceRef>;

export function sourcePath(raw: string, refs: SourceRefs): string {
	if (!raw.startsWith("@")) return raw;
	const entry = refs.get(raw);
	if (!entry) throw new Error(`Unknown source ${raw}. Available: ${[...refs.keys()].join(", ")}`);
	return entry.path;
}

// Keep the lookup local to the call, outside the model's JSON arguments.
// A default search can also rediscover a registered document.
const searchRefs = Symbol("searchRefs");
export function resultPath(input: { path?: string; [searchRefs]?: SourceRefs }, absolute: string): string {
	const refs = input[searchRefs];
	if (!refs) return absolute;
	for (const [name, entry] of refs) if (entry.path === absolute) return name;
	return absolute;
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
