/**
 * One entry per Paseo MCP tool: the timeline label, the context shown after it,
 * and how the expanded details lay out the call.
 *
 * Labels are fixed text so truncation never hides them. Actions read verb-first
 * ("Send message"); the context goes in the summary.
 */

import type { McpToolIdentity } from "../agent-types.js";
import { getPaseoToolLeafName, isPaseoToolName } from "../tool-name-normalization.js";
import { stripAgentMessageHeader } from "./agent-message.js";

type ToolInput = Readonly<Record<string, unknown>>;

/** `targetAgent` is the target agent's title when known, else its ID. */
export type PaseoToolContext = (input: ToolInput, targetAgent: string | undefined) => unknown;

export interface PaseoToolDetailSpec {
  promptField?: string;
  inputOrder?: readonly string[];
  outputFields?: readonly string[];
}

export type ToolCallOpenTargetKind =
  | "agent"
  | "workspace"
  | "terminal"
  | "schedule"
  | "pull_request"
  | "browser"
  | "task"
  | "file";

export type ToolValueLocation =
  | { source: "input"; field: string }
  | { source: "result"; path: readonly string[]; textPattern?: RegExp }
  | { source: "inputOrResult"; inputField: string; resultPath: readonly string[] };

export interface PaseoToolOpenTargetSpec {
  kind: ToolCallOpenTargetKind;
  idFrom: ToolValueLocation;
  workspaceIdFrom?: ToolValueLocation;
  projectIdFrom?: ToolValueLocation;
  cwdFrom?: ToolValueLocation;
}

export interface PaseoToolEntry {
  label: string;
  completedLabel: string;
  context?: PaseoToolContext;
  detail?: PaseoToolDetailSpec;
  openTarget?: PaseoToolOpenTargetSpec;
}

const WORKSPACE_FIELDS = [
  "title",
  "workspaceId",
  "projectId",
  "isolation",
  "path",
  "mode",
  "worktreeSlug",
  "branchName",
  "baseBranch",
  "branch",
  "prNumber",
  "forge",
  "metadata",
] as const;
const AGENT_FIELDS = [
  "title",
  "agentId",
  "provider",
  "workspaceId",
  "cwd",
  "sessionMode",
  "modeId",
  "background",
  "detached",
  "subscribe",
  "notifyOnFinish",
  "internal",
  "settings",
  "labels",
] as const;
const AUTOMATION_FIELDS = [
  "name",
  "id",
  "cron",
  "timezone",
  "provider",
  "cwd",
  "isolation",
  "archiveOnFinish",
  "maxRuns",
  "expiresIn",
  "clearExpires",
] as const;
const BROWSER_FIELDS = [
  "browserId",
  "url",
  "ref",
  "sourceRef",
  "targetRef",
  "value",
  "text",
  "key",
  "button",
  "doubleClick",
  "modifiers",
  "filePaths",
  "fullPage",
  "maxEntries",
  "timeoutMs",
  "deltaX",
  "deltaY",
  "width",
  "height",
  "function",
] as const;

const AUTOMATION_OUTPUT = ["id", "status", "nextRunAt", "expiresAt"] as const;

function field(...keys: string[]): PaseoToolContext {
  return (input) => keys.map((key) => input[key]).find(isPresent);
}

/** The receiver, then what it was sent; an unknown receiver reads as a short ID. */
function sentMessage(): PaseoToolContext {
  return (input, agent) => {
    const receiver = agent === input.agentId ? shortAgentId(agent) : agent;
    // The header opens the prompt, so a bounded head is enough; prompts can be megabytes.
    const prompt =
      typeof input.prompt === "string"
        ? stripAgentMessageHeader(input.prompt.slice(0, 2_000)).trim()
        : "";
    return [receiver, prompt].filter((part) => part && part.length > 0).join(" · ") || undefined;
  };
}

function shortAgentId(agentId: string | undefined): string | undefined {
  return agentId?.split("::").at(-1)?.slice(0, 8);
}

function targetAgent(): PaseoToolContext {
  return (_input, agent) => agent;
}

function fieldOrTargetAgent(key: string): PaseoToolContext {
  return (input, agent) => (isPresent(input[key]) ? input[key] : agent);
}

function workspaceContext(): PaseoToolContext {
  return (input) =>
    [input.title, input.branchName, input.branch, baseName(input.path)].find(isPresent);
}

function viewportContext(): PaseoToolContext {
  return (input) =>
    typeof input.width === "number" && typeof input.height === "number"
      ? `${input.width}×${input.height}`
      : undefined;
}

function isPresent(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "number";
}

function baseName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.split(/[\\/]/).findLast((segment) => segment.length > 0);
}

const AGENT_INPUT_OPEN_TARGET: PaseoToolOpenTargetSpec = {
  kind: "agent",
  idFrom: { source: "input", field: "agentId" },
};

const WORKSPACE_OPEN_TARGET: PaseoToolOpenTargetSpec = {
  kind: "workspace",
  idFrom: { source: "inputOrResult", inputField: "workspaceId", resultPath: ["workspaceId"] },
};

const TERMINAL_INPUT_OPEN_TARGET: PaseoToolOpenTargetSpec = {
  kind: "terminal",
  idFrom: { source: "input", field: "terminalId" },
};

const SCHEDULE_INPUT_OPEN_TARGET: PaseoToolOpenTargetSpec = {
  kind: "schedule",
  idFrom: { source: "input", field: "id" },
};

const BROWSER_INPUT_OPEN_TARGET: PaseoToolOpenTargetSpec = {
  kind: "browser",
  idFrom: { source: "input", field: "browserId" },
};

const TASK_PROJECT_ID_FROM: ToolValueLocation = {
  source: "inputOrResult",
  inputField: "projectId",
  resultPath: ["task", "projectId"],
};

function browser(
  label: string,
  completedLabel: string,
  context?: PaseoToolContext,
  openTarget: PaseoToolOpenTargetSpec | false = BROWSER_INPUT_OPEN_TARGET,
): PaseoToolEntry {
  return {
    label,
    completedLabel,
    ...(context ? { context } : {}),
    detail: { inputOrder: BROWSER_FIELDS },
    ...(openTarget ? { openTarget } : {}),
  };
}

export const PASEO_TOOL_CATALOG = {
  // Agents
  create_agent: {
    label: "Create agent",
    completedLabel: "Created agent",
    context: field("title", "initialPrompt"),
    detail: {
      promptField: "initialPrompt",
      inputOrder: AGENT_FIELDS,
      outputFields: ["agentId", "status", "detached", "subscribed", "currentModeId", "cwd"],
    },
    openTarget: { kind: "agent", idFrom: { source: "result", path: ["agentId"] } },
  },
  send_agent_prompt: {
    label: "Send message",
    completedLabel: "Sent message",
    context: sentMessage(),
    detail: {
      promptField: "prompt",
      inputOrder: AGENT_FIELDS,
      outputFields: ["status", "subscribed", "lastMessage", "permission"],
    },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },
  subscribe_agent: {
    label: "Subscribe to agent",
    completedLabel: "Subscribed to agent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId", "serverId"] },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },
  unsubscribe_agent: {
    label: "Unsubscribe from agent",
    completedLabel: "Unsubscribed from agent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId", "serverId"] },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },
  list_agent_subscriptions: {
    label: "List agent subscriptions",
    completedLabel: "Listed agent subscriptions",
  },
  get_agent_status: {
    label: "Check agent",
    completedLabel: "Checked agent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId"] },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },
  get_agent_activity: {
    label: "Read agent activity",
    completedLabel: "Read agent activity",
    context: targetAgent(),
    detail: { inputOrder: ["agentId", "limit"] },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },
  list_agents: {
    label: "List agents",
    completedLabel: "Listed agents",
    context: field("query", "workspaceId", "cwd"),
    detail: {
      inputOrder: [
        "query",
        "workspaceId",
        "cwd",
        "statuses",
        "labels",
        "includeArchived",
        "includeBackground",
        "limit",
        "serverId",
      ],
    },
  },
  update_agent: {
    label: "Update agent",
    completedLabel: "Updated agent",
    context: fieldOrTargetAgent("name"),
    detail: { inputOrder: AGENT_FIELDS },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },
  set_agent_mode: {
    label: "Set agent mode",
    completedLabel: "Set agent mode",
    context: field("modeId"),
    detail: { inputOrder: ["agentId", "modeId"] },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },
  cancel_agent: {
    label: "Cancel agent",
    completedLabel: "Canceled agent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId"] },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },
  archive_agent: {
    label: "Archive agent",
    completedLabel: "Archived agent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId"] },
  },
  unarchive_agent: {
    label: "Unarchive agent",
    completedLabel: "Unarchived agent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId"] },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },
  kill_agent: {
    label: "Kill agent",
    completedLabel: "Killed agent",
    context: targetAgent(),
    detail: { inputOrder: ["agentId"] },
  },
  list_pending_permissions: { label: "List permissions", completedLabel: "Listed permissions" },
  respond_to_permission: {
    label: "Respond to permission",
    completedLabel: "Responded to permission",
    context: targetAgent(),
    detail: { inputOrder: ["agentId", "requestId", "response"] },
    openTarget: AGENT_INPUT_OPEN_TARGET,
  },

  // Workspaces and scripts
  create_workspace: {
    label: "Create workspace",
    completedLabel: "Created workspace",
    context: workspaceContext(),
    detail: { inputOrder: WORKSPACE_FIELDS, outputFields: ["workspaceId", "projectId"] },
    openTarget: { kind: "workspace", idFrom: { source: "result", path: ["workspaceId"] } },
  },
  list_hosts: { label: "List hosts", completedLabel: "Listed hosts" },
  list_workspaces: {
    label: "List workspaces",
    completedLabel: "Listed workspaces",
    context: field("query", "projectId", "cwd"),
    detail: {
      inputOrder: [
        "query",
        "projectId",
        "cwd",
        "includeArchived",
        "includeBackground",
        "limit",
        "serverId",
      ],
    },
  },
  inspect_workspace: {
    label: "Inspect workspace",
    completedLabel: "Inspected workspace",
    context: field("workspaceId"),
    detail: { inputOrder: ["workspaceId", "serverId"] },
    openTarget: WORKSPACE_OPEN_TARGET,
  },
  rename_workspace: {
    label: "Rename workspace",
    completedLabel: "Renamed workspace",
    context: field("title"),
    detail: { inputOrder: ["title", "workspaceId"] },
    openTarget: WORKSPACE_OPEN_TARGET,
  },
  update_workspace: {
    label: "Update workspace",
    completedLabel: "Updated workspace",
    context: field("title", "workspaceId"),
    detail: { inputOrder: ["title", "workspaceId", "metadata"] },
    openTarget: WORKSPACE_OPEN_TARGET,
  },
  archive_workspace: {
    label: "Archive workspace",
    completedLabel: "Archived workspace",
    context: field("workspaceId"),
    detail: {
      inputOrder: ["workspaceId"],
      outputFields: ["workspaceId", "archivedAgentIds", "removedDirectory"],
    },
  },
  unarchive_workspace: {
    label: "Unarchive workspace",
    completedLabel: "Unarchived workspace",
    context: field("workspaceId"),
    detail: {
      inputOrder: ["workspaceId"],
      outputFields: ["workspaceId", "action", "restoredWorktree", "unarchivedAgentIds"],
    },
    openTarget: WORKSPACE_OPEN_TARGET,
  },
  list_workspace_scripts: {
    label: "List scripts",
    completedLabel: "Listed scripts",
    detail: { inputOrder: ["workspaceId"] },
  },
  start_workspace_script: {
    label: "Start script",
    completedLabel: "Started script",
    context: field("scriptName"),
    detail: { inputOrder: ["workspaceId", "scriptName"] },
    openTarget: {
      kind: "terminal",
      idFrom: { source: "result", path: ["script", "terminalId"] },
      workspaceIdFrom: { source: "input", field: "workspaceId" },
    },
  },
  stop_workspace_script: {
    label: "Stop script",
    completedLabel: "Stopped script",
    context: field("scriptName"),
    detail: { inputOrder: ["workspaceId", "scriptName"] },
  },

  // Terminals
  create_terminal: {
    label: "Create terminal",
    completedLabel: "Created terminal",
    context: field("name", "command"),
    detail: { inputOrder: ["cwd", "workspaceId", "name", "command"] },
    openTarget: {
      kind: "terminal",
      idFrom: { source: "result", path: ["id"] },
      workspaceIdFrom: { source: "input", field: "workspaceId" },
      cwdFrom: { source: "inputOrResult", inputField: "cwd", resultPath: ["cwd"] },
    },
  },
  list_terminals: {
    label: "List terminals",
    completedLabel: "Listed terminals",
    detail: { inputOrder: ["cwd", "all"] },
  },
  capture_terminal: {
    label: "Read terminal",
    completedLabel: "Read terminal",
    context: field("terminalId"),
    detail: { inputOrder: ["terminalId", "lines"] },
    openTarget: TERMINAL_INPUT_OPEN_TARGET,
  },
  send_terminal_keys: {
    label: "Send keys",
    completedLabel: "Sent keys",
    context: field("keys"),
    detail: { inputOrder: ["terminalId", "keys", "literal"] },
    openTarget: TERMINAL_INPUT_OPEN_TARGET,
  },
  kill_terminal: {
    label: "Kill terminal",
    completedLabel: "Killed terminal",
    context: field("terminalId"),
    detail: { inputOrder: ["terminalId"] },
  },

  subscribe_change_request: {
    label: "Watch change request",
    completedLabel: "Watching change request",
    context: field("url"),
    openTarget: {
      kind: "pull_request",
      idFrom: { source: "inputOrResult", inputField: "url", resultPath: ["url"] },
    },
  },
  unsubscribe_change_request: {
    label: "Stop watching change request",
    completedLabel: "Stopped watching change request",
    context: field("url"),
  },
  change_request_update: {
    label: "Change request update",
    completedLabel: "Change request update",
  },

  // Schedules and heartbeats
  create_schedule: {
    label: "Create schedule",
    completedLabel: "Created schedule",
    context: field("name", "cron"),
    detail: {
      promptField: "prompt",
      inputOrder: AUTOMATION_FIELDS,
      outputFields: AUTOMATION_OUTPUT,
    },
    openTarget: { kind: "schedule", idFrom: { source: "result", path: ["id"] } },
  },
  create_heartbeat: {
    label: "Create heartbeat",
    completedLabel: "Created heartbeat",
    context: field("name", "cron"),
    detail: {
      promptField: "prompt",
      inputOrder: AUTOMATION_FIELDS,
      outputFields: AUTOMATION_OUTPUT,
    },
    openTarget: { kind: "schedule", idFrom: { source: "result", path: ["id"] } },
  },
  update_schedule: {
    label: "Update schedule",
    completedLabel: "Updated schedule",
    context: field("name", "id"),
    detail: { promptField: "prompt", inputOrder: AUTOMATION_FIELDS },
    openTarget: SCHEDULE_INPUT_OPEN_TARGET,
  },
  list_schedules: { label: "List schedules", completedLabel: "Listed schedules" },
  inspect_schedule: {
    label: "Inspect schedule",
    completedLabel: "Inspected schedule",
    context: field("id"),
    detail: { inputOrder: ["id"] },
    openTarget: SCHEDULE_INPUT_OPEN_TARGET,
  },
  schedule_logs: {
    label: "Read schedule logs",
    completedLabel: "Read schedule logs",
    context: field("id"),
    detail: { inputOrder: ["id"] },
    openTarget: SCHEDULE_INPUT_OPEN_TARGET,
  },
  run_schedule_once: {
    label: "Run schedule",
    completedLabel: "Ran schedule",
    context: field("id"),
    detail: { inputOrder: ["id"] },
    openTarget: SCHEDULE_INPUT_OPEN_TARGET,
  },
  pause_schedule: {
    label: "Pause schedule",
    completedLabel: "Paused schedule",
    context: field("id"),
    detail: { inputOrder: ["id"] },
    openTarget: SCHEDULE_INPUT_OPEN_TARGET,
  },
  resume_schedule: {
    label: "Resume schedule",
    completedLabel: "Resumed schedule",
    context: field("id"),
    detail: { inputOrder: ["id"] },
    openTarget: SCHEDULE_INPUT_OPEN_TARGET,
  },
  delete_schedule: {
    label: "Delete schedule",
    completedLabel: "Deleted schedule",
    context: field("id"),
    detail: { inputOrder: ["id"] },
  },
  delete_heartbeat: {
    label: "Delete heartbeat",
    completedLabel: "Deleted heartbeat",
    context: field("id"),
    detail: { inputOrder: ["id"] },
  },

  // Providers
  list_providers: { label: "List providers", completedLabel: "Listed providers" },
  list_models: {
    label: "List models",
    completedLabel: "Listed models",
    context: field("provider"),
    detail: { inputOrder: ["provider"] },
  },
  get_model_quota: {
    label: "Check model quota",
    completedLabel: "Checked model quota",
    context: field("models"),
    detail: { inputOrder: ["models"] },
  },
  list_profiles: { label: "List profiles", completedLabel: "Listed profiles" },
  inspect_provider: {
    label: "Inspect provider",
    completedLabel: "Inspected provider",
    context: field("provider"),
    detail: { inputOrder: ["provider", "cwd", "settings"] },
  },

  // Media
  generate_image: {
    label: "Generate image",
    completedLabel: "Generated image",
    context: field("prompt"),
    detail: { inputOrder: ["prompt", "images", "model", "size", "quality", "background"] },
    openTarget: {
      kind: "file",
      idFrom: {
        source: "result",
        path: ["path"],
        textPattern: /\bFull-size file:\s*([^\r\n]+)/,
      },
    },
  },
  view_video: {
    label: "View video",
    completedLabel: "Viewed video",
    context: field("path"),
    detail: { inputOrder: ["path", "start", "end", "fps", "modalities", "resolution"] },
    openTarget: { kind: "file", idFrom: { source: "input", field: "path" } },
  },
  transcribe_audio: {
    label: "Transcribe audio",
    completedLabel: "Transcribed audio",
    context: field("path"),
    detail: { inputOrder: ["path", "language"] },
    openTarget: { kind: "file", idFrom: { source: "input", field: "path" } },
  },
  call_user: {
    label: "Call the user",
    completedLabel: "Called the user",
    context: field("title"),
    detail: { inputOrder: ["title", "background", "questions"] },
  },
  phone_call_result: {
    label: "Phone call",
    completedLabel: "Phone call",
  },

  // Backlog tasks
  list_backlog_tasks: {
    label: "List tasks",
    completedLabel: "Listed tasks",
    context: field("query", "projectId"),
    detail: { inputOrder: ["projectId", "status", "query", "allProjects"] },
  },
  get_backlog_task: {
    label: "Read task",
    completedLabel: "Read task",
    context: field("taskId"),
    detail: { inputOrder: ["taskId", "projectId"] },
    openTarget: {
      kind: "task",
      idFrom: { source: "input", field: "taskId" },
      projectIdFrom: TASK_PROJECT_ID_FROM,
    },
  },
  create_backlog_task: {
    label: "Create task",
    completedLabel: "Created task",
    context: field("title"),
    detail: { inputOrder: ["title", "description", "projectId"] },
    openTarget: {
      kind: "task",
      idFrom: { source: "result", path: ["task", "id"] },
      projectIdFrom: TASK_PROJECT_ID_FROM,
    },
  },
  update_backlog_task: {
    label: "Update task",
    completedLabel: "Updated task",
    context: field("title", "taskId"),
    detail: { inputOrder: ["taskId", "projectId", "title", "description", "status"] },
    openTarget: {
      kind: "task",
      idFrom: { source: "input", field: "taskId" },
      projectIdFrom: TASK_PROJECT_ID_FROM,
    },
  },
  resolve_backlog_task: {
    label: "Resolve task",
    completedLabel: "Resolved task",
    context: field("taskId"),
    detail: { inputOrder: ["taskId", "projectId"] },
  },
  delete_backlog_task: {
    label: "Delete task",
    completedLabel: "Deleted task",
    context: field("taskId"),
    detail: { inputOrder: ["taskId", "projectId"] },
  },

  // Browser
  browser_list_hosts: browser("List browser hosts", "Listed browser hosts", undefined, false),
  browser_list_tabs: browser("List browser tabs", "Listed browser tabs", undefined, false),
  browser_new_tab: browser("Open browser tab", "Opened browser tab", field("url"), {
    kind: "browser",
    idFrom: {
      source: "result",
      path: ["result", "browserId"],
      textPattern: /\bbrowserId=([0-9a-zA-Z_-]+)/,
    },
    workspaceIdFrom: { source: "result", path: ["context", "workspaceId"] },
  }),
  browser_close_tab: browser("Close browser tab", "Closed browser tab", field("browserId"), false),
  browser_navigate: browser("Navigate", "Navigated", field("url")),
  browser_back: browser("Go back", "Went back"),
  browser_forward: browser("Go forward", "Went forward"),
  browser_reload: browser("Reload page", "Reloaded page"),
  browser_snapshot: browser("Snapshot page", "Snapshotted page"),
  browser_screenshot: browser("Take screenshot", "Took screenshot"),
  browser_click: browser("Click element", "Clicked element", field("ref")),
  browser_hover: browser("Hover element", "Hovered element", field("ref")),
  browser_drag: browser("Drag element", "Dragged element", field("sourceRef")),
  browser_fill: browser("Fill field", "Filled field", field("ref")),
  browser_select: browser("Select option", "Selected option", field("value", "ref")),
  browser_type: browser("Type text", "Typed text", field("text")),
  browser_keypress: browser("Press key", "Pressed key", field("key")),
  browser_upload: browser("Upload files", "Uploaded files", field("filePaths")),
  browser_wait: browser("Wait for page", "Waited for page", field("text", "url")),
  browser_scroll: browser("Scroll page", "Scrolled page"),
  browser_resize: browser("Resize browser", "Resized browser", viewportContext()),
  browser_logs: browser("Read browser logs", "Read browser logs"),
  browser_evaluate: browser("Run JavaScript", "Ran JavaScript", field("function")),
} satisfies Record<string, PaseoToolEntry>;

export type PaseoToolName = keyof typeof PASEO_TOOL_CATALOG;

export function getPaseoToolEntry(leafName: string): PaseoToolEntry | undefined {
  return Object.prototype.hasOwnProperty.call(PASEO_TOOL_CATALOG, leafName)
    ? PASEO_TOOL_CATALOG[leafName as PaseoToolName]
    : undefined;
}

/**
 * Resolves the catalog leaf name for any Paseo tool call, including OpenCode's unprefixed
 * `paseo_<tool>` names without MCP identity alongside `mcp__paseo__<tool>` and `paseo.<tool>`.
 */
export function resolvePaseoToolLeafName(toolName: string, mcp?: McpToolIdentity): string | null {
  if (isPaseoToolName(toolName, mcp)) return getPaseoToolLeafName(toolName, mcp);
  if (mcp) return null;
  const normalized = toolName.trim().toLowerCase();
  return normalized.startsWith("paseo_") && !normalized.startsWith("paseo__")
    ? normalized.slice("paseo_".length)
    : null;
}
