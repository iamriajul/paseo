import type { McpToolIdentity, ToolCallDetail } from "../agent-types.js";
import { getToolCallOpenTarget, NOTIFICATION_SENDER_KEY } from "./open-target.js";

/** An agent a timeline row is about. Without `serverId` it is on the host that sent the row. */
export interface AgentRef {
  agentId: string;
  serverId?: string;
}

export function agentNotificationMetadata(sender: {
  id: string;
  serverId?: string;
}): Record<string, unknown> {
  return {
    [NOTIFICATION_SENDER_KEY]: {
      agentId: sender.id,
      ...(sender.serverId ? { serverId: sender.serverId } : {}),
    },
  };
}

/**
 * The agent a tool call row can open: the sender of an agent notification, the agent a Paseo tool
 * acted on, or the agent it created. Null for every other call.
 */
export function getToolCallAgentRef(call: {
  toolName: string;
  mcp?: McpToolIdentity;
  detail: ToolCallDetail | undefined;
  metadata?: Record<string, unknown>;
}): AgentRef | null {
  const target = getToolCallOpenTarget(call);
  if (target?.kind !== "agent") return null;
  return { agentId: target.id, ...(target.serverId ? { serverId: target.serverId } : {}) };
}
