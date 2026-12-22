import { describe, expect, it } from "vitest";
import { agentNotificationMetadata, getToolCallAgentRef } from "./agent-ref.js";

const unknown = (input: unknown, output: unknown = null) => ({
  type: "unknown" as const,
  input,
  output,
});

describe("getToolCallAgentRef", () => {
  it("names the agent a notification came from", () => {
    const detail = { type: "plain_text" as const, label: "Child", text: "done" };
    expect(
      getToolCallAgentRef({
        toolName: "agent_finished",
        detail,
        metadata: agentNotificationMetadata({ id: "child", serverId: "srv" }),
      }),
    ).toEqual({ agentId: "child", serverId: "srv" });
    // A row a daemon wrote before it named the sender opens nothing.
    expect(getToolCallAgentRef({ toolName: "agent_finished", detail })).toBeNull();
  });

  it("names the agent a message went to, on this host or another", () => {
    const toolName = "mcp__paseo__send_agent_prompt";
    expect(
      getToolCallAgentRef({ toolName, detail: unknown({ agentId: "a", prompt: "Hi" }) }),
    ).toEqual({ agentId: "a" });
    expect(getToolCallAgentRef({ toolName, detail: unknown({ agentId: "srv::a" }) })).toEqual({
      agentId: "a",
      serverId: "srv",
    });
  });

  it("names a created agent once the call returns it", () => {
    const toolName = "mcp__paseo__create_agent";
    const input = { title: "Reviewer" };
    expect(getToolCallAgentRef({ toolName, detail: unknown(input) })).toBeNull();
    expect(
      getToolCallAgentRef({
        toolName,
        detail: unknown(input, { content: [{ type: "text", text: '{"agentId":"new"}' }] }),
      }),
    ).toEqual({ agentId: "new" });
    expect(
      getToolCallAgentRef({
        toolName,
        detail: unknown({ serverId: "srv" }, { structuredContent: { agentId: "new" } }),
      }),
    ).toEqual({ agentId: "new", serverId: "srv" });
  });

  it("ignores another server's tool that also takes an agentId", () => {
    expect(
      getToolCallAgentRef({
        toolName: "mcp__other__send_agent_prompt",
        detail: unknown({ agentId: "a" }),
      }),
    ).toBeNull();
  });
});
