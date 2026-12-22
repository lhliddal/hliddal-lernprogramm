import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";
import type { PlanToolContext } from "./plan.ts";

const input = Type.Object({
	nodeId: Type.String({ minLength: 1, description: "Exact node id from plan_init." }),
});

/** Advance the visible position during explanation-only teaching. This records
 * coverage of a node without asserting that the learner mastered it. */
export function planPositionTool(ctx: PlanToolContext): AgentTool<typeof input> {
	return {
		name: "plan_position",
		label: "plan_position",
		description: "Record the current plan node when teaching without questions. Call before explaining each node. This records position only.",
		parameters: input,
		execute: serverExecute("plan_position", input, async ({ nodeId }) => {
			const record = ctx.chatStore.getChat(ctx.chatId);
			if (!record?.tree?.nodes.some(node => node.id === nodeId)) {
				return { ok: false, error: "Unknown plan node. Use an exact id from plan_init." };
			}
			return { ok: true, nodeId };
		}),
	};
}
