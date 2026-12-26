import type { McpToolIdentity, ToolCallDetail } from "../agent-types.js";
import {
  getPaseoToolEntry,
  PASEO_TOOL_CATALOG,
  type PaseoToolName,
  resolvePaseoToolLeafName,
} from "./catalog.js";
import { toSummaryText } from "./summary-text.js";

export { agentNotificationMetadata, getToolCallAgentRef, type AgentRef } from "./agent-ref.js";
export {
  getToolCallOpenTarget,
  type ToolCallOpenTarget,
  type ToolCallStatus,
} from "./open-target.js";
export type { ToolCallOpenTargetKind } from "./catalog.js";
export { legacyAgentNotificationToolCall, stripAgentMessageHeader } from "./agent-message.js";
export {
  buildPaseoToolDetailSections,
  type PaseoToolDetailField,
  type PaseoToolDetailSection,
} from "./detail-sections.js";
export { MAX_SUMMARY_CHARS } from "./summary-text.js";
export type { PaseoToolName };

export interface PaseoToolDisplayInput {
  toolName: string;
  mcp?: McpToolIdentity;
  detail: ToolCallDetail;
  /** Title of the agent named by the call's `agentId`, when the caller knows it. */
  targetAgentTitle?: string;
}

export interface PaseoToolDisplay {
  displayName: string;
  summary?: string;
}

export const PASEO_TOOL_NAMES = Object.keys(PASEO_TOOL_CATALOG) as readonly PaseoToolName[];

/** Returns null for tools outside the Paseo namespace. */
export function buildPaseoToolDisplay(input: PaseoToolDisplayInput): PaseoToolDisplay | null {
  // Canonical details own internal lifecycle rows such as worktree setup.
  if (input.detail.type !== "unknown") return null;
  const leafName = resolvePaseoToolLeafName(input.toolName, input.mcp);
  if (!leafName) return null;
  const entry = getPaseoToolEntry(leafName);
  if (!entry) return { displayName: humanizeLeafName(leafName) };

  const toolInput = readToolInput(input.detail);
  const targetAgent = input.targetAgentTitle ?? readString(toolInput.agentId);
  const summary = formatContext(entry.context?.(toolInput, targetAgent));
  return { displayName: entry.label, ...(summary ? { summary } : {}) };
}

/** A semantic action label for summaries, sharing the tool presentation catalog. */
export function getPaseoToolActionLabel(toolName: string, mcp?: McpToolIdentity): string | null {
  const leafName = resolvePaseoToolLeafName(toolName, mcp);
  if (!leafName) return null;
  return getPaseoToolEntry(leafName)?.completedLabel ?? humanizeLeafName(leafName);
}

/** The agent a Paseo call acts on, so callers can resolve its title. */
export function getPaseoToolTargetAgentId(
  toolName: string,
  detail: ToolCallDetail | undefined,
  mcp?: McpToolIdentity,
): string | null {
  if (!detail || !resolvePaseoToolLeafName(toolName, mcp)) return null;
  return readString(readToolInput(detail).agentId) ?? null;
}

function readToolInput(detail: ToolCallDetail): Readonly<Record<string, unknown>> {
  if (detail.type !== "unknown") return {};
  const value = detail.input;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function formatContext(value: unknown): string | undefined {
  if (typeof value === "string") return toSummaryText(value);
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    const [first, ...rest] = value;
    const head = typeof first === "string" ? toSummaryText(first) : undefined;
    if (!head) return undefined;
    return rest.length > 0 ? `${head} +${rest.length}` : head;
  }
  return undefined;
}

function humanizeLeafName(leafName: string): string {
  const sentence = leafName
    .replace(/[._-]+/g, " ")
    .trim()
    .toLowerCase();
  return `${sentence[0]?.toUpperCase() ?? ""}${sentence.slice(1)}`;
}
