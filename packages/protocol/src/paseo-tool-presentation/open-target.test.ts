import { describe, expect, it } from "vitest";
import {
  agentNotificationMetadata,
  buildPaseoToolDetailSections,
  getToolCallOpenTarget,
} from "./index.js";

const unknown = (input: unknown, output: unknown = null) => ({
  type: "unknown" as const,
  input,
  output,
});

describe("getToolCallOpenTarget", () => {
  it("resolves Claude Code's wrapped { output: {...} } result for create_agent and formats Result fields", () => {
    const toolName = "mcp__paseo__create_agent";
    const input = { title: "Worker", workspaceId: "wks_1", provider: "claude" };
    const claudeOutput = {
      output: {
        agentId: "agt_claude_1",
        type: "claude",
        status: "running",
        cwd: "/repo/work",
        workspaceId: "wks_1",
      },
    };

    expect(
      getToolCallOpenTarget({
        toolName,
        status: "completed",
        detail: unknown(input, claudeOutput),
      }),
    ).toEqual({
      kind: "agent",
      id: "agt_claude_1",
    });

    const sections = buildPaseoToolDetailSections(toolName, input, claudeOutput);
    expect(sections?.at(-1)).toEqual({
      kind: "fields",
      title: "Result",
      fields: [
        { label: "Agent", value: "agt_claude_1" },
        { label: "Status", value: "running" },
        { label: "Working directory", value: "/repo/work" },
      ],
    });
  });

  it("unwraps { output: '<json>' } and resolves remote serverId from input, result, or prefix", () => {
    const toolName = "mcp__paseo__create_agent";
    expect(
      getToolCallOpenTarget({
        toolName,
        detail: unknown({ title: "A" }, { output: '{"agentId":"agt_json"}' }),
      }),
    ).toEqual({ kind: "agent", id: "agt_json" });

    expect(
      getToolCallOpenTarget({
        toolName,
        detail: unknown({ serverId: "srv_in" }, { structuredContent: { agentId: "agt_1" } }),
      }),
    ).toEqual({ kind: "agent", id: "agt_1", serverId: "srv_in" });

    expect(
      getToolCallOpenTarget({
        toolName,
        detail: unknown({}, { output: { agentId: "agt_2", serverId: "srv_out" } }),
      }),
    ).toEqual({ kind: "agent", id: "agt_2", serverId: "srv_out" });

    expect(
      getToolCallOpenTarget({
        toolName,
        detail: unknown({}, { output: { agentId: "srv_pfx::agt_3" } }),
      }),
    ).toEqual({ kind: "agent", id: "agt_3", serverId: "srv_pfx" });
  });

  it("resolves OpenCode unprefixed paseo_* tool rows and count-prefixed JSON string results", () => {
    const input = { title: "OC Worker", workspaceId: "wks_oc", provider: "opencode" };
    const prefixedOutput = `availableModes_count=2\n\n${JSON.stringify({
      agentId: "agt_opencode_1",
      status: "running",
      cwd: "/repo/oc",
      availableModes: ["default", "plan"],
    })}`;
    const bareOutput = JSON.stringify({ agentId: "agt_opencode_bare", status: "running" });

    expect(
      getToolCallOpenTarget({
        toolName: "paseo_create_agent",
        status: "completed",
        detail: unknown(input, prefixedOutput),
      }),
    ).toEqual({ kind: "agent", id: "agt_opencode_1" });

    expect(
      getToolCallOpenTarget({
        toolName: "paseo_create_agent",
        status: "completed",
        detail: unknown(input, bareOutput),
      }),
    ).toEqual({ kind: "agent", id: "agt_opencode_bare" });

    const sections = buildPaseoToolDetailSections("paseo_create_agent", input, prefixedOutput);
    expect(sections?.at(-1)).toEqual({
      kind: "fields",
      title: "Result",
      fields: [
        { label: "Agent", value: "agt_opencode_1" },
        { label: "Status", value: "running" },
        { label: "Working directory", value: "/repo/oc" },
      ],
    });
  });

  it("resolves agent notifications and unarchive_agent, and excludes archive_agent / kill_agent / list_agents", () => {
    expect(
      getToolCallOpenTarget({
        toolName: "agent_finished",
        detail: { type: "plain_text", label: "Child", text: "done" },
        metadata: agentNotificationMetadata({ id: "agt_child", serverId: "srv" }),
      }),
    ).toEqual({ kind: "agent", id: "agt_child", serverId: "srv" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__unarchive_agent",
        detail: unknown({ agentId: "agt_old" }),
      }),
    ).toEqual({ kind: "agent", id: "agt_old" });

    for (const excluded of [
      "archive_agent",
      "kill_agent",
      "list_agents",
      "list_agent_subscriptions",
    ]) {
      expect(
        getToolCallOpenTarget({
          toolName: `mcp__paseo__${excluded}`,
          detail: unknown({ agentId: "agt_1" }),
        }),
      ).toBeNull();
    }
  });

  it("resolves workspace targets and excludes archive_workspace / list_workspaces", () => {
    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__create_workspace",
        detail: unknown(
          { isolation: "worktree", serverId: "srv_w" },
          { output: { workspaceId: "wks_new", projectId: "prj_1" } },
        ),
      }),
    ).toEqual({ kind: "workspace", id: "wks_new", serverId: "srv_w" });

    for (const tool of [
      "inspect_workspace",
      "rename_workspace",
      "update_workspace",
      "unarchive_workspace",
    ]) {
      expect(
        getToolCallOpenTarget({
          toolName: `mcp__paseo__${tool}`,
          detail: unknown({ workspaceId: "wks_in" }),
        }),
      ).toEqual({ kind: "workspace", id: "wks_in" });
    }

    // inspect_workspace({}) without input workspaceId reads from result.
    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__inspect_workspace",
        detail: unknown({}, { structuredContent: { workspaceId: "wks_self" } }),
      }),
    ).toEqual({ kind: "workspace", id: "wks_self" });

    for (const excluded of ["archive_workspace", "list_workspaces"]) {
      expect(
        getToolCallOpenTarget({
          toolName: `mcp__paseo__${excluded}`,
          detail: unknown({ workspaceId: "wks_1" }, { output: { workspaceId: "wks_1" } }),
        }),
      ).toBeNull();
    }
  });

  it("resolves terminal targets including start_workspace_script when it names a terminal", () => {
    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__create_terminal",
        detail: unknown(
          { cwd: "/repo/a", name: "dev" },
          { output: { id: "term_1", name: "dev", cwd: "/repo/a" } },
        ),
      }),
    ).toEqual({ kind: "terminal", id: "term_1", cwd: "/repo/a" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__capture_terminal",
        detail: unknown({ terminalId: "term_2" }),
      }),
    ).toEqual({ kind: "terminal", id: "term_2" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__send_terminal_keys",
        detail: unknown({ terminalId: "term_3", keys: "ls" }),
      }),
    ).toEqual({ kind: "terminal", id: "term_3" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__start_workspace_script",
        detail: unknown(
          { workspaceId: "wks_1", scriptName: "dev" },
          { output: { script: { scriptName: "dev", terminalId: "term_script" } } },
        ),
      }),
    ).toEqual({ kind: "terminal", id: "term_script", workspaceId: "wks_1" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__start_workspace_script",
        detail: unknown(
          { workspaceId: "wks_1", scriptName: "build" },
          { output: { script: { scriptName: "build", terminalId: null } } },
        ),
      }),
    ).toBeNull();

    for (const excluded of ["kill_terminal", "list_terminals", "stop_workspace_script"]) {
      expect(
        getToolCallOpenTarget({
          toolName: `mcp__paseo__${excluded}`,
          detail: unknown({ terminalId: "term_1", workspaceId: "wks_1" }),
        }),
      ).toBeNull();
    }
  });

  it("resolves schedules, heartbeats, and excludes deletes/lists", () => {
    for (const creator of ["create_schedule", "create_heartbeat"]) {
      expect(
        getToolCallOpenTarget({
          toolName: `mcp__paseo__${creator}`,
          detail: unknown({ cron: "0 9 * * *" }, { output: { id: "sch_1" } }),
        }),
      ).toEqual({ kind: "schedule", id: "sch_1" });
    }

    for (const tool of [
      "update_schedule",
      "inspect_schedule",
      "pause_schedule",
      "resume_schedule",
      "run_schedule_once",
      "schedule_logs",
    ]) {
      expect(
        getToolCallOpenTarget({
          toolName: `mcp__paseo__${tool}`,
          detail: unknown({ id: "sch_2" }),
        }),
      ).toEqual({ kind: "schedule", id: "sch_2" });
    }

    for (const excluded of ["delete_schedule", "delete_heartbeat", "list_schedules"]) {
      expect(
        getToolCallOpenTarget({
          toolName: `mcp__paseo__${excluded}`,
          detail: unknown({ id: "sch_1" }),
        }),
      ).toBeNull();
    }
  });

  it("resolves pull request URLs for subscribe_change_request and change_request_update", () => {
    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__subscribe_change_request",
        detail: unknown({ url: "https://github.com/org/repo/pull/42" }),
      }),
    ).toEqual({ kind: "pull_request", id: "https://github.com/org/repo/pull/42" });

    expect(
      getToolCallOpenTarget({
        toolName: "change_request_update",
        detail: {
          type: "plain_text",
          label: "https://github.com/org/repo/pull/42",
          text: "Checks passed.",
        },
      }),
    ).toEqual({ kind: "pull_request", id: "https://github.com/org/repo/pull/42" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__unsubscribe_change_request",
        detail: unknown({ url: "https://github.com/org/repo/pull/42" }),
      }),
    ).toBeNull();
  });

  it("resolves browser tabs from structuredContent, Claude text, or browserId input", () => {
    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__browser_new_tab",
        detail: unknown(
          { url: "https://example.com" },
          {
            structuredContent: {
              ok: true,
              result: {
                command: "new_tab",
                browserId: "br_1",
                workspaceId: "wks_1",
                url: "https://example.com",
              },
              context: { workspaceId: "wks_1" },
            },
          },
        ),
      }),
    ).toEqual({ kind: "browser", id: "br_1", workspaceId: "wks_1" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__browser_new_tab",
        detail: unknown(
          { url: "https://example.com" },
          {
            output:
              "Created browser tab browserId=550e8400-e29b-41d4-a716-446655440000 location=server url=https://example.com. Use this browserId for tab-scoped browser tools.",
          },
        ),
      }),
    ).toEqual({ kind: "browser", id: "550e8400-e29b-41d4-a716-446655440000" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__browser_click",
        detail: unknown({ browserId: "br_2", ref: "@e1" }),
      }),
    ).toEqual({ kind: "browser", id: "br_2" });

    for (const excluded of ["browser_close_tab", "browser_list_tabs", "browser_list_hosts"]) {
      expect(
        getToolCallOpenTarget({
          toolName: `mcp__paseo__${excluded}`,
          detail: unknown({ browserId: "br_2" }),
        }),
      ).toBeNull();
    }
  });

  it("resolves backlog tasks and file targets", () => {
    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__create_backlog_task",
        detail: unknown(
          { title: "Fix bug" },
          { output: { task: { id: "tsk_1", projectId: "prj_1" } } },
        ),
      }),
    ).toEqual({ kind: "task", id: "tsk_1", projectId: "prj_1" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__update_backlog_task",
        detail: unknown({ taskId: "tsk_2", projectId: "prj_2", title: "Renamed" }),
      }),
    ).toEqual({ kind: "task", id: "tsk_2", projectId: "prj_2" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__get_backlog_task",
        detail: unknown(
          { taskId: "tsk_3" },
          { structuredContent: { task: { id: "tsk_3", projectId: "prj_3" } } },
        ),
      }),
    ).toEqual({ kind: "task", id: "tsk_3", projectId: "prj_3" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__generate_image",
        detail: unknown(
          { prompt: "A cat" },
          {
            output:
              "Generated with gpt-image-1. Full-size file: /tmp/cat image.png\nThe user already sees it.",
          },
        ),
      }),
    ).toEqual({ kind: "file", id: "/tmp/cat image.png" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__generate_image",
        detail: unknown({ prompt: "A cat" }, { structuredContent: { path: "/tmp/cat2.png" } }),
      }),
    ).toEqual({ kind: "file", id: "/tmp/cat2.png" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__view_video",
        detail: unknown({ path: "demos/walkthrough.mp4" }),
      }),
    ).toEqual({ kind: "file", id: "demos/walkthrough.mp4" });

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__transcribe_audio",
        detail: unknown({ path: "/tmp/voice.ogg" }),
      }),
    ).toEqual({ kind: "file", id: "/tmp/voice.ogg" });
  });

  it("returns null when a call failed, was canceled, or lacks an ID while running", () => {
    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__send_agent_prompt",
        status: "failed",
        detail: unknown({ agentId: "agt_1", prompt: "hi" }),
      }),
    ).toBeNull();

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__browser_click",
        status: "completed",
        detail: unknown(
          { browserId: "br_1", ref: "@e1" },
          { structuredContent: { ok: false, error: { code: "browser_stale_ref" } } },
        ),
      }),
    ).toBeNull();

    expect(
      getToolCallOpenTarget({
        toolName: "mcp__paseo__create_workspace",
        status: "running",
        detail: unknown({ isolation: "worktree" }, null),
      }),
    ).toBeNull();
  });
});
