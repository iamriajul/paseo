import { readFile } from "node:fs/promises";
import { claudeConfigDir, claudeTranscriptPath } from "./project-dir.js";

/**
 * Cap the compaction summary so recent post-compaction messages always keep at least
 * ~70k of the 100k-char handoff/fork budget.
 */
export const MAX_COMPACTION_SUMMARY_CHARS = 30_000;
const TRUNCATED_SUFFIX = "\n[Compacted summary truncated]";

export interface ReadClaudeCompactionSummaryInput {
  cwd: string;
  sessionId: string;
  configDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Only consider compaction summaries written at or before this epoch ms (for mid-chat forks). */
  beforeTimestampMs?: number | null;
  maxChars?: number;
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") {
    return content.trim();
  }
  if (!Array.isArray(content)) {
    return "";
  }
  const parts: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      const trimmed = (block as { text: string }).text.trim();
      if (trimmed) parts.push(trimmed);
    }
  }
  return parts.join("\n\n").trim();
}

function capSummary(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const available = Math.max(0, maxChars - TRUNCATED_SUFFIX.length);
  return text.slice(0, available).trimEnd() + TRUNCATED_SUFFIX;
}

function parseCompactionSummaryLine(
  line: string,
  beforeTimestampMs: number | null | undefined,
): string | null {
  if (!line || !line.includes('"isCompactSummary"')) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  if (parsed.isCompactSummary !== true || parsed.isSidechain === true) {
    return null;
  }

  if (beforeTimestampMs != null) {
    if (typeof parsed.timestamp !== "string") return null;
    const entryMs = Date.parse(parsed.timestamp);
    if (!Number.isFinite(entryMs) || entryMs > beforeTimestampMs) {
      return null;
    }
  }

  const message = parsed.message as { content?: unknown } | undefined;
  return extractMessageText(message?.content) || null;
}

/**
 * Reads the latest non-sidechain compaction summary (`isCompactSummary: true`) from a Claude Code
 * session's `.jsonl` transcript file. Returns `null` if the transcript is missing, unreadable, or
 * has no compaction summary. Never throws so a provider switch or fork is never blocked by disk IO.
 */
export async function readLatestClaudeCompactionSummary(
  input: ReadClaudeCompactionSummaryInput,
): Promise<string | null> {
  const sessionId = input.sessionId.trim();
  if (!sessionId || !input.cwd.trim()) return null;

  const configDir = input.configDir ?? (input.env ? claudeConfigDir(input.env) : undefined);
  const maxChars = input.maxChars ?? MAX_COMPACTION_SUMMARY_CHARS;

  let raw: string;
  try {
    const transcriptPath = await claudeTranscriptPath({
      cwd: input.cwd,
      sessionId,
      configDir,
    });
    raw = await readFile(transcriptPath, "utf8");
  } catch {
    return null;
  }

  if (!raw.includes('"isCompactSummary"')) {
    return null;
  }

  const lines = raw.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const text = parseCompactionSummaryLine(lines[i]?.trim() ?? "", input.beforeTimestampMs);
    if (text) {
      return capSummary(text, maxChars);
    }
  }

  return null;
}
