import { describe, expect, it } from "vitest";
import type { CacheWarmStop, PromptCacheHistoryEntry } from "@getpaseo/protocol/agent-cache-warm";
import { indexWarmUpStops } from "./miss-causes.js";

const MINUTE = 60_000;

describe("indexWarmUpStops", () => {
  function request(at: string, gapMs: number | null, readTokens: number): PromptCacheHistoryEntry {
    return {
      at,
      kind: "turn",
      readTokens,
      writeTokens: 100_000 - readTokens,
      uncachedTokens: 0,
      gapMs,
      previousInputTokens: 100_000,
    };
  }

  const stop: CacheWarmStop = { at: "2026-11-07T10:04:00Z", reason: "moved", account: "n***u" };

  it("puts a stop on the expired miss whose gap it fell in", () => {
    const requests = [
      request("2026-11-07T10:00:00Z", null, 0),
      request("2026-11-07T10:30:00Z", 30 * MINUTE, 0),
    ];
    const { byRequest, latestOpen } = indexWarmUpStops({
      requests,
      stops: [stop],
      cacheWindowMs: 5 * MINUTE,
    });
    expect(byRequest.get("2026-11-07T10:30:00Z")).toEqual(stop);
    expect(latestOpen).toBeNull();
  });

  it("leaves a hit and a miss inside the window alone", () => {
    const requests = [
      request("2026-11-07T10:00:00Z", null, 0),
      request("2026-11-07T10:04:30Z", 4.5 * MINUTE, 0),
    ];
    const { byRequest } = indexWarmUpStops({
      requests,
      stops: [stop],
      cacheWindowMs: 5 * MINUTE,
    });
    expect(byRequest.size).toBe(0);
  });

  it("returns a stop no request has followed yet as the open one", () => {
    const { latestOpen } = indexWarmUpStops({
      requests: [request("2026-11-07T10:00:00Z", null, 0)],
      stops: [stop],
      cacheWindowMs: 5 * MINUTE,
    });
    expect(latestOpen).toEqual(stop);
  });
});
