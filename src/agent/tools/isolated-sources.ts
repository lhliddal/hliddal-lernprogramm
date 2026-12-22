import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ChatStore } from "../../core/ports.ts";
import { parseFilePaths } from "../../core/file-paths.ts";
import { resolveSourcePath } from "./fs-shared.ts";

/** Attachments are native quoted path references in learner messages. Resolve
 * them through the same protected-file policy as the underlying tools. */
export function isolatedSourcePath(raw: string, chatId: string, store: Pick<ChatStore, "getChat">): string {
	const record = store.getChat(chatId);
	if (!record) throw new Error("Chat not found");
	const candidate = resolveSourcePath(raw);
	for (const message of record.messages) {
		if (message.role !== "user") continue;
		const blocks = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
		for (const block of blocks) {
			if (block.type !== "text") continue;
			for (const part of parseFilePaths(block.text)) {
				if (part.kind !== "path") continue;
				try {
					if (resolveSourcePath(part.path) === candidate) return candidate;
				} catch { /* A protected or unavailable reference grants no access. */ }
			}
		}
	}
	throw new Error("Access denied: this file was not explicitly attached to this chat.");
}

/** Preserve native implementations and validation, limiting only their input
 * paths. Discovery, web and arbitrary background tools are deliberately absent. */
export function isolatedSourceTools(tools: Record<string, AgentTool<any>>, chatId: string, store: Pick<ChatStore, "getChat">): Record<string, AgentTool<any>> {
	const scoped: Record<string, AgentTool<any>> = {};
	for (const name of ["read", "pdf", "show_image"]) {
		const tool = tools[name];
		if (!tool) continue;
		scoped[name] = {
			...tool,
			description: tool.description + " In this isolated chat only explicitly attached files may be accessed.",
			execute: async (id, args, signal, onUpdate) => {
				const resolved = isolatedSourcePath(args.path, chatId, store);
				return tool.execute(id, { ...args, path: resolved }, signal, onUpdate);
			},
		};
	}
	return scoped;
}
