import { describe, expect, it } from "vitest";
import type { PromptCacheHistoryEntry } from "@getpaseo/protocol/agent-cache-warm";
import { listSessionRequests } from "./requests.js";

const MINUTE = 60_000;
const T0 = Date.parse("2026-11-06T09:00:00.000Z");
const at = (minute: number) => new Date(T0 + minute * MINUTE).toISOString();

function request(
  minute: number,
  extra: Partial<PromptCacheHistoryEntry> = {},
): PromptCacheHistoryEntry {
  return {
    at: at(minute),
    kind: "request",
    readTokens: 1_000,
    writeTokens: 0,
    uncachedTokens: 0,
    gapMs: MINUTE,
    previousInputTokens: 1_000,
    ...extra,
  };
}

const miss = { readTokens: 0, writeTokens: 1_000 };
const history = {
  requests: [
    request(0, { kind: "turn" }),
    request(1, miss),
    request(2, { kind: "warm-up" }),
    request(60, { kind: "turn", gapMs: 58 * MINUTE, ...miss }),
    request(61),
  ],
  compactions: [],
  accounts: [{ at: at(1), account: "B", from: "A", reason: "quota", missAt: at(1) }],
  warmUpStops: [{ at: at(5), reason: "capped" }],
};

describe("listSessionRequests", () => {
  it("names the cause of each miss, newest first", () => {
    const listed = listSessionRequests({
      history,
      cacheWindowMs: 5 * MINUTE,
      filter: "misses",
      limit: 10,
    });
    expect(listed.requests.map((row) => row.entry.at)).toEqual([at(60), at(1)]);
    expect(listed.requests[0]?.warmUpStop?.reason).toBe("capped");
    expect(listed.requests[1]?.switchedAccount?.account).toBe("B");
  });

  it("returns the newest up to the limit and how many there are in all", () => {
    const listed = listSessionRequests({
      history,
      cacheWindowMs: 5 * MINUTE,
      filter: "all",
      limit: 2,
    });
    expect(listed.requests.map((row) => row.entry.at)).toEqual([at(61), at(60)]);
    expect(listed.total).toBe(5);
  });

  it("keeps to the range", () => {
    const listed = listSessionRequests({
      history,
      cacheWindowMs: 5 * MINUTE,
      filter: "all",
      limit: 10,
      fromMs: T0 + MINUTE,
      toMs: T0 + 60 * MINUTE,
    });
    expect(listed.requests.map((row) => row.entry.at)).toEqual([at(2), at(1)]);
  });
});
