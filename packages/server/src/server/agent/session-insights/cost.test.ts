import { describe, expect, it } from "vitest";
import type {
  PromptCacheHistoryEntry,
  PromptCacheRequestKind,
} from "@getpaseo/protocol/agent-cache-warm";
import { createRequestPricer } from "@getpaseo/protocol/claude-pricing";
import { summarizeCost, summarizeWarmUpPayback } from "./cost.js";

const MINUTE = 60_000;
const FIVE_MINUTES = 5 * MINUTE;

let clock = 0;

function entry(
  kind: PromptCacheRequestKind,
  readTokens: number,
  gapMinutes: number | null,
): PromptCacheHistoryEntry {
  clock += (gapMinutes ?? 0) * MINUTE + 1;
  return {
    at: new Date(clock).toISOString(),
    kind,
    readTokens,
    writeTokens: 1_000 - readTokens,
    uncachedTokens: 0,
    gapMs: gapMinutes === null ? null : gapMinutes * MINUTE,
  };
}

describe("summarizeCost", () => {
  // 1M-token context on Opus 5.5: a read costs $0.20, a 5m write $5.
  function opus(
    kind: PromptCacheRequestKind,
    readTokens: number,
    writeTokens: number,
    gapMinutes: number | null,
  ): PromptCacheHistoryEntry {
    return {
      ...entry(kind, 0, gapMinutes),
      readTokens,
      writeTokens,
      model: "claude-opus-5-5",
      ...(gapMinutes === null ? {} : { previousInputTokens: 1_000_000 }),
    };
  }
  const price = createRequestPricer({ fallbackModel: null, fallbackTtl: "5m" });

  it("splits warm-up spend from work and counts what a kept cache saved", () => {
    const requests = [
      opus("turn", 0, 1_000_000, null),
      opus("warm-up", 1_000_000, 0, 4),
      opus("warm-up", 1_000_000, 0, 4),
      opus("turn", 1_000_000, 0, 3),
    ];
    const cost = summarizeCost({
      requests,
      cacheWindowMs: FIVE_MINUTES,
      price,
      nowMs: Date.parse(requests.at(-1)?.at ?? ""),
    });
    expect(cost.warmUpUsd).toBeCloseTo(0.4, 6);
    expect(cost.workUsd).toBeCloseTo(5 + 0.2, 6);
    // The return read 1M instead of writing it: $5 avoided, less the $0.20 read.
    expect(cost.payback).toMatchObject({ kept: 1, lapsed: 0, ongoing: false });
    expect(cost.payback.savedUsd).toBeCloseTo(4.8, 6);
  });

  it("counts warm-ups that ended in a miss, or ran out with no return, as lapsed", () => {
    const missed = [
      opus("turn", 0, 1_000_000, null),
      opus("warm-up", 1_000_000, 0, 4),
      opus("turn", 0, 1_000_000, 60),
      opus("warm-up", 1_000_000, 0, 4),
    ];
    const lastAt = Date.parse(missed.at(-1)?.at ?? "");
    const ranOut = summarizeWarmUpPayback({
      requests: missed,
      price,
      cacheWindowMs: FIVE_MINUTES,
      nowMs: lastAt + 10 * MINUTE,
    });
    expect(ranOut).toMatchObject({ kept: 0, lapsed: 2, ongoing: false });
    expect(ranOut.lapsedUsd).toBeCloseTo(0.4, 6);

    const stillWarm = summarizeWarmUpPayback({
      requests: missed,
      price,
      cacheWindowMs: FIVE_MINUTES,
      nowMs: lastAt + MINUTE,
    });
    expect(stillWarm).toMatchObject({ lapsed: 1, ongoing: true });
  });

  it("prices each request on its own model and leaves unknown models out", () => {
    const requests = [
      opus("turn", 0, 1_000_000, null),
      { ...opus("turn", 0, 1_000_000, 1), model: "claude-haiku-5-5" },
      { ...opus("turn", 0, 1_000_000, 1), model: "gpt-5" },
    ];
    const cost = summarizeCost({
      requests,
      cacheWindowMs: FIVE_MINUTES,
      price,
      nowMs: Date.parse(requests.at(-1)!.at),
    });
    // Opus writes 1M for $5; Haiku past 100k is $0.50 input, $0.625 for a 5m write.
    expect(cost.workUsd).toBeCloseTo(5.625, 6);
    expect(cost.unpriced).toBe(1);
  });
});
