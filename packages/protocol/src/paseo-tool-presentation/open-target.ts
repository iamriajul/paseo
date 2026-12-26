import type { McpToolIdentity, ToolCallDetail } from "../agent-types.js";
import {
  getPaseoToolEntry,
  type PaseoToolOpenTargetSpec,
  resolvePaseoToolLeafName,
  type ToolCallOpenTargetKind,
  type ToolValueLocation,
} from "./catalog.js";
import { unwrapMcpResult } from "./mcp-result.js";

/** Tool call metadata naming the agent a lifecycle notification came from. */
export const NOTIFICATION_SENDER_KEY = "paseoSenderAgent";

export type ToolCallStatus = "executing" | "running" | "completed" | "failed" | "canceled";

export interface ToolCallOpenTarget {
  kind: ToolCallOpenTargetKind;
  id: string;
  serverId?: string;
  workspaceId?: string;
  projectId?: string;
  cwd?: string;
}

/**
 * The entity a tool call row opens: the sender of an agent notification, the PR URL on a change
 * request update, or the input/result target declared in `PASEO_TOOL_CATALOG`. Returns null when
 * the call failed, removed the target, lists many items, or has no resolved ID yet.
 */
export function getToolCallOpenTarget(call: {
  toolName: string;
  mcp?: McpToolIdentity;
  status?: ToolCallStatus;
  detail: ToolCallDetail | undefined;
  metadata?: Record<string, unknown>;
}): ToolCallOpenTarget | null {
  if (call.status === "failed" || call.status === "canceled") return null;

  const sender = readPrefixedRef(call.metadata?.[NOTIFICATION_SENDER_KEY], "agentId");
  if (sender) {
    return {
      kind: "agent",
      id: sender.id,
      ...(sender.serverId ? { serverId: sender.serverId } : {}),
    };
  }

  if (
    !call.mcp &&
    call.toolName.trim().toLowerCase() === "change_request_update" &&
    call.detail?.type === "plain_text"
  ) {
    const url = readHttpUrl(call.detail.label);
    return url ? { kind: "pull_request", id: url } : null;
  }

  if (call.detail?.type !== "unknown") return null;

  const leafName = resolvePaseoToolLeafName(call.toolName, call.mcp);
  const spec = leafName ? getPaseoToolEntry(leafName)?.openTarget : undefined;
  if (!spec) return null;

  const input = call.detail.input;
  const rawOutput = call.detail.output;
  const result = unwrapMcpResult(rawOutput);
  if (isFailureResult(result)) return null;
  let rawText: string | undefined;
  if (typeof result === "string") rawText = result;
  else if (typeof rawOutput === "string") rawText = rawOutput;

  return resolveCatalogOpenTarget(spec, input, result, rawText);
}

function resolveCatalogOpenTarget(
  spec: PaseoToolOpenTargetSpec,
  input: unknown,
  result: unknown,
  rawText: string | undefined,
): ToolCallOpenTarget | null {
  const rawId = readLocation(spec.idFrom, input, result, rawText);
  if (!rawId) return null;

  const supportsServerPrefix = spec.kind === "agent" || spec.kind === "workspace";
  const parsedId = supportsServerPrefix ? splitServerPrefix(rawId) : { id: rawId };
  const serverId =
    parsedId.serverId ?? readString(input, "serverId") ?? readString(result, "serverId");

  const workspaceId = spec.workspaceIdFrom
    ? (readLocation(spec.workspaceIdFrom, input, result, rawText) ??
      (spec.kind === "browser" ? readStringAtPath(result, ["result", "workspaceId"]) : undefined))
    : undefined;
  const projectId = spec.projectIdFrom
    ? readLocation(spec.projectIdFrom, input, result, rawText)
    : undefined;
  const cwd = spec.cwdFrom ? readLocation(spec.cwdFrom, input, result, rawText) : undefined;

  return {
    kind: spec.kind,
    id: parsedId.id,
    ...(serverId ? { serverId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(cwd ? { cwd } : {}),
  };
}

function readLocation(
  location: ToolValueLocation,
  input: unknown,
  result: unknown,
  rawText: string | undefined,
): string | undefined {
  switch (location.source) {
    case "input":
      return readString(input, location.field);
    case "result":
      return readResultLocation(result, rawText, location.path, location.textPattern);
    case "inputOrResult":
      return (
        readString(input, location.inputField) ??
        readResultLocation(result, rawText, location.resultPath, undefined)
      );
  }
}

function readResultLocation(
  result: unknown,
  rawText: string | undefined,
  path: readonly string[],
  textPattern: RegExp | undefined,
): string | undefined {
  const direct = readStringAtPath(result, path);
  if (direct) return direct;
  if (textPattern && rawText !== undefined) {
    const match = textPattern.exec(rawText);
    const captured = match?.[1]?.trim();
    if (captured) return captured;
  }
  return undefined;
}

function readStringAtPath(value: unknown, path: readonly string[]): string | undefined {
  let current: unknown = value;
  for (let index = 0; index < path.length - 1; index += 1) {
    if (!isRecord(current)) return undefined;
    current = current[path[index]!];
  }
  const leaf = path.at(-1);
  return leaf ? readString(current, leaf) : undefined;
}

function readPrefixedRef(
  value: unknown,
  key: string,
): { id: string; serverId?: string } | undefined {
  const raw = readString(value, key);
  if (!raw) return undefined;
  const split = splitServerPrefix(raw);
  const serverId = split.serverId ?? readString(value, "serverId");
  return { id: split.id, ...(serverId ? { serverId } : {}) };
}

function splitServerPrefix(value: string): { id: string; serverId?: string } {
  const separator = value.indexOf("::");
  if (separator > 0 && separator + 2 < value.length) {
    return { serverId: value.slice(0, separator), id: value.slice(separator + 2) };
  }
  return { id: value };
}

function readHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : undefined;
}

function isFailureResult(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return value.ok === false || typeof value.error === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  if (typeof field !== "string") return undefined;
  const trimmed = field.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
