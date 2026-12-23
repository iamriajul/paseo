import type { McpToolIdentity, ToolCallDetail } from "../agent-types.js";
import { getPaseoToolLeafName, isPaseoToolName } from "../tool-name-normalization.js";
import { unwrapMcpResult } from "./mcp-result.js";

/** An agent a timeline row is about. Without `serverId` it is on the host that sent the row. */
export interface AgentRef {
  agentId: string;
  serverId?: string;
}

/** Tool call metadata naming the agent a lifecycle notification came from. */
const NOTIFICATION_SENDER_KEY = "paseoSenderAgent";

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
  const sender = readAgentRef(call.metadata?.[NOTIFICATION_SENDER_KEY]);
  if (sender) return sender;
  if (call.detail?.type !== "unknown" || !isPaseoToolName(call.toolName, call.mcp)) return null;
  const target = readAgentRef(call.detail.input);
  if (target) return target;
  if (getPaseoToolLeafName(call.toolName, call.mcp) !== "create_agent") return null;
  const created = readAgentRef(unwrapMcpResult(call.detail.output));
  const host = readString(call.detail.input, "serverId");
  return created && !created.serverId && host ? { ...created, serverId: host } : created;
}

/** An agent on another host can carry its host in the ID, as `<serverId>::<agentId>`. */
function readAgentRef(value: unknown): AgentRef | null {
  const id = readString(value, "agentId");
  if (!id) return null;
  const separator = id.indexOf("::");
  if (separator > 0) {
    return { serverId: id.slice(0, separator), agentId: id.slice(separator + 2) };
  }
  const serverId = readString(value, "serverId");
  return { agentId: id, ...(serverId ? { serverId } : {}) };
}

function readString(value: unknown, key: string): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" && field.length > 0 ? field : undefined;
}
