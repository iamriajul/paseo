import { describe, expect, it } from "vitest";
import type {
  PromptCacheHistoryEntry,
  PromptCacheRequestKind,
} from "@getpaseo/protocol/agent-cache-warm";
import { summarizePromptCacheHistory } from "./prompt-cache-history";

const MINUTE = 60_000;

let clock = 0;

function entry(
  kind: PromptCacheRequestKind,
  readTokens: number,
  gapMinutes: number | null,
  extra: Partial<PromptCacheHistoryEntry> = {},
): PromptCacheHistoryEntry {
  clock += (gapMinutes ?? 0) * MINUTE + 1;
  return {
    at: new Date(clock).toISOString(),
    kind,
    readTokens,
    writeTokens: 1_000 - readTokens,
    uncachedTokens: 0,
    gapMs: gapMinutes === null ? null : gapMinutes * MINUTE,
    ...extra,
  };
}

describe("summarizePromptCacheHistory", () => {
  it("returns null before any request is recorded", () => {
    expect(summarizePromptCacheHistory(undefined)).toBeNull();
    expect(summarizePromptCacheHistory([])).toBeNull();
  });

  it("marks only misses a warm cache could have avoided", () => {
    const summary = summarizePromptCacheHistory([
      entry("turn", 0, null),
      entry("request", 900, 1),
      entry("turn", 0, 2, { afterCompaction: true }),
      entry("turn", 100, 30),
    ]);
    // The first request after a compaction is left out of the bars entirely.
    expect(summary?.bars.map((bar) => bar.avoidableMiss)).toEqual([false, false, true]);
    expect(summary?.bars[2]).toMatchObject({ hit: false, ratio: 0.1 });
    expect(summary?.cachedShare).toBeCloseTo(1_000 / 3_000);
  });
});

describe("requests with no prompt cache", () => {
  // Claude Code ran GPT through CLIProxyAPI between two Opus turns: those requests read and wrote
  // nothing, so they are neither hits nor misses.
  function gpt(gapMinutes: number): PromptCacheHistoryEntry {
    return {
      ...entry("turn", 0, gapMinutes, { model: "gpt-6.1-terra" }),
      writeTokens: 0,
      uncachedTokens: 95_000,
    };
  }
  const requests = [
    entry("turn", 0, null, { model: "claude-opus-5-5" }),
    gpt(1),
    gpt(1),
    entry("turn", 900, 1, { model: "claude-opus-5-5" }),
  ];

  it("leaves them out of the pill's bars and the cached share", () => {
    const summary = summarizePromptCacheHistory(requests);
    expect(summary?.bars).toHaveLength(2);
    expect(summary?.bars.some((bar) => bar.avoidableMiss)).toBe(false);
    expect(summary?.cachedShare).toBeCloseTo(0.45);
  });
});
