import { describe, expect, it } from "vitest";
import {
  recordPromptCacheRequest,
  type AgentPromptCacheState,
  type PromptCacheHistoryEntry,
} from "@getpaseo/protocol/agent-cache-warm";
import type { SessionInsights } from "@getpaseo/protocol/session-insights";
import type { ChatEvent } from "./chat-index.js";
import { summarizeSession, type SessionRecord, type SummaryInput } from "./summarize.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.parse("2026-11-06T09:00:00.000Z");

/** A request `atMin` in, with `context` thousand tokens of input, read from the cache. */
function request(
  atMin: number,
  kind: PromptCacheHistoryEntry["kind"],
  context: number,
  extra: Partial<PromptCacheHistoryEntry> = {},
): PromptCacheHistoryEntry {
  const input = context * 1_000;
  return {
    at: new Date(T0 + atMin * MINUTE).toISOString(),
    kind,
    readTokens: input,
    writeTokens: 0,
    uncachedTokens: 0,
    gapMs: MINUTE,
    model: "claude-opus-5-5",
    previousInputTokens: input,
    ...extra,
  };
}

function event(atMin: number, kind: ChatEvent["kind"], size: number, extra = {}): ChatEvent {
  return { seq: Math.round(atMin * 100), atMs: T0 + atMin * MINUTE, kind, size, ...extra };
}

function summarize(
  record: Partial<SessionRecord>,
  input: Partial<SummaryInput> = {},
): SessionInsights {
  return summarizeSession({
    record: {
      requests: [],
      compactions: [],
      events: [],
      chatStartMs: null,
      readFromMs: null,
      ...record,
    },
    cacheWindowMs: HOUR,
    maxSlots: 60,
    busy: false,
    nowMs: T0 + 24 * HOUR,
    label: (item) => `event ${item.seq}`,
    ...input,
  })!;
}

const FRESH = { gapMs: null, previousInputTokens: undefined, readTokens: 0, writeTokens: 50_000 };

describe("summarizeSession", () => {
  it("has nothing to say about a session with nothing recorded", () => {
    expect(
      summarizeSession({
        record: {
          requests: [],
          compactions: [],
          events: [],
          chatStartMs: null,
          readFromMs: null,
        },
        cacheWindowMs: HOUR,
        maxSlots: 60,
        busy: false,
        nowMs: T0,
        label: () => undefined,
      }),
    ).toBeNull();
  });

  it("puts context, actions, messages, misses and warm-ups on one time axis", () => {
    const insights = summarize({
      requests: [
        request(1, "turn", 50, FRESH),
        request(1.5, "request", 80),
        request(5, "warm-up", 900),
        request(30, "turn", 90, { readTokens: 0, writeTokens: 90_000 }),
      ],
      events: [
        event(0, "message", 100),
        event(1.2, "commands", 100),
        event(1.3, "reads", 100, { failed: true }),
        event(29, "message", 100),
      ],
    });
    expect(insights.slotMs).toBe(MINUTE);
    expect(insights.slots).toEqual([
      { startMs: T0, messages: 1 },
      {
        startMs: T0 + MINUTE,
        activeMs: 30_000,
        commands: 1,
        reads: 1,
        failedActions: 1,
        requests: 2,
        costUsd: expect.any(Number),
        contextTokens: 80_000,
        peakContextTokens: 80_000,
      },
      // A warm-up fork's own size is not the agent's context.
      {
        startMs: T0 + 5 * MINUTE,
        warmUps: 1,
        costUsd: expect.any(Number),
        warmUpCostUsd: expect.any(Number),
      },
      { startMs: T0 + 29 * MINUTE, messages: 1 },
      {
        startMs: T0 + 30 * MINUTE,
        requests: 1,
        misses: 1,
        costUsd: expect.any(Number),
        contextTokens: 90_000,
        peakContextTokens: 90_000,
      },
    ]);
    expect(insights.totals).toMatchObject({
      activeMs: 30_000,
      actions: 2,
      failedActions: 1,
      messages: 2,
      misses: 1,
      warmUps: 1,
      peakContextTokens: 90_000,
    });
  });

  it("keeps a long session inside the slot budget, on the viewer's own days", () => {
    const requests = Array.from({ length: 5_000 }, (_, index) =>
      request(index * 12, "request", 100),
    );
    const { slots, slotMs } = summarize({ requests }, { maxSlots: 48, utcOffsetMinutes: 360 });
    expect(slots.length).toBeLessThanOrEqual(48);
    expect(slotMs).toBe(24 * HOUR);
    expect((slots[1]!.startMs + 6 * HOUR) % (24 * HOUR)).toBe(0);
  });

  it("describes only the range asked for, and what the context was before it", () => {
    const record = {
      requests: [
        request(0, "turn", 50, FRESH),
        request(10, "request", 60),
        request(20, "request", 70),
        request(30, "request", 75),
      ],
      events: [event(5, "commands", 100), event(15, "edits", 100), event(30, "reads", 100)],
    };
    const middle = summarize(record, { fromMs: T0 + 10 * MINUTE, toMs: T0 + 20 * MINUTE });
    expect(middle.totals).toMatchObject({ requests: 1, actions: 1, peakContextTokens: 60_000 });
    expect(middle.openingContextTokens).toBe(50_000);
    // The session's last moment belongs to the last range.
    const last = summarize(record, { fromMs: T0 + 20 * MINUTE });
    expect(last.totals).toMatchObject({ requests: 2, actions: 1 });
    expect(summarize(record, { lastMs: 10 * MINUTE }).totals).toEqual(last.totals);
  });

  it("splits growth by stored size, and leaves the rest to thinking and replies", () => {
    const insights = summarize({
      requests: [
        request(0, "turn", 50, FRESH),
        request(1, "request", 80),
        request(2, "request", 81),
      ],
      events: [
        event(0.2, "commands", 35_000),
        event(0.4, "reads", 17_500),
        // Worth 10k tokens by size, but the context only grew by 1k.
        event(1.5, "edits", 35_000),
      ],
    });
    expect(insights.growth.sources).toEqual([
      { source: "replies", tokens: 15_000 },
      { source: "commands", tokens: 10_000 },
      { source: "reads", tokens: 5_000 },
      { source: "edits", tokens: 1_000 },
    ]);
    expect(insights.growth.jumps[0]).toEqual({
      atMs: T0 + MINUTE,
      addedTokens: 30_000,
      contextTokens: 80_000,
      source: "commands",
      label: "event 20",
      others: 1,
    });
  });

  it("does not blame a jump on a tool call too small to explain it", () => {
    const { growth } = summarize({
      requests: [request(0, "turn", 50, FRESH), request(1, "request", 90)],
      events: [event(0.5, "commands", 700)],
    });
    expect(growth.jumps).toEqual([
      {
        atMs: T0 + MINUTE,
        addedTokens: 40_000,
        contextTokens: 90_000,
        source: "replies",
        others: 0,
      },
    ]);
  });

  it("does not count the summary a compaction leaves as growth", () => {
    const insights = summarize({
      requests: [
        request(0, "turn", 500, FRESH),
        request(10, "request", 60, { afterCompaction: true }),
        request(11, "request", 62),
      ],
      compactions: [
        { at: new Date(T0 + 9 * MINUTE).toISOString(), trigger: "manual", preTokens: 500_000 },
      ],
    });
    expect(insights.growth.sources).toEqual([{ source: "replies", tokens: 2_000 }]);
    expect(insights.compactions).toEqual([
      {
        atMs: T0 + 9 * MINUTE,
        trigger: "manual",
        beforeTokens: 500_000,
        afterTokens: 60_000,
      },
    ]);
  });

  it("takes compactions from the chat for the time before the journal began", () => {
    const insights = summarize({
      requests: [request(600, "request", 100)],
      compactions: [{ at: new Date(T0 + 700 * MINUTE).toISOString(), trigger: "auto" }],
      events: [
        event(0, "message", 10),
        event(60, "compaction", 0, { trigger: "manual", preTokens: 300_000 }),
        event(700, "compaction", 0, { trigger: "auto" }),
      ],
    });
    expect(insights.compactions.map((entry) => (entry.atMs - T0) / MINUTE)).toEqual([700, 60]);
    expect(insights.requestsFromMs).toBe(T0 + 600 * MINUTE);
  });

  it("blames nothing on tool calls that are still being read", () => {
    const insights = summarize({
      requests: [
        request(0, "turn", 50, FRESH),
        request(10, "request", 90),
        request(20, "request", 95),
      ],
      events: [event(9, "commands", 1_000), event(15, "commands", 7_000)],
      chatStartMs: T0 - HOUR,
      readFromMs: T0 + 9 * MINUTE,
    });
    expect(insights.reading).toEqual({ readFromMs: T0 + 9 * MINUTE });
    expect(insights.session.startMs).toBe(T0 - HOUR);
    expect(insights.growth.jumps.map((jump) => jump.addedTokens)).toEqual([5_000]);
  });

  it("lists the turns that stand out with the prompt that began each", () => {
    const { turns } = summarize({
      requests: [
        request(1, "turn", 50, FRESH),
        request(20, "request", 60),
        request(40, "turn", 200),
      ],
      events: [event(0, "message", 10), event(10, "commands", 10), event(39, "message", 10)],
    });
    expect(turns).toEqual([
      expect.objectContaining({
        startMs: T0 + MINUTE,
        endMs: T0 + 20 * MINUTE,
        prompt: "event 0",
        requests: 2,
        actions: 1,
        addedTokens: 10_000,
      }),
      expect.objectContaining({ prompt: "event 3900", addedTokens: 140_000 }),
    ]);
  });

  it.each([
    { name: "renewed the expired cache", writeTokens: 352_776, blamed: false },
    { name: "wrote only a cache of its own", writeTokens: 39_671, blamed: true },
  ])("counts a late warm-up that $name as one miss", ({ writeTokens, blamed }) => {
    const sample = (atMin: number, readTokens: number, written: number, warmUp: boolean) => ({
      at: new Date(T0 + atMin * MINUTE).toISOString(),
      turnId: warmUp ? null : "turn-1",
      isWarmPing: warmUp,
      ...(warmUp ? { forkWarmUp: true } : {}),
      readTokens,
      writeTokens: written,
      uncachedTokens: 0,
      writeTtl: "5m" as const,
      model: "claude-opus-5-5",
    });
    const state = [
      sample(0, 364_000, 1_616, false),
      sample(5.5, 12_840, writeTokens, true),
      sample(7, 365_616, 500, false),
    ].reduce<AgentPromptCacheState | undefined>(
      (previous, next) => recordPromptCacheRequest(previous, next),
      undefined,
    );
    const requests = state?.history ?? [];
    expect(requests[1]?.warmUpMissed === true).toBe(blamed);

    const insights = summarize({ requests }, { cacheWindowMs: 5 * MINUTE });
    expect(insights.totals).toMatchObject({ misses: 1, hits: 1, warmUps: 1 });
    expect(insights.slots.filter((slot) => slot.misses)).toEqual([
      expect.objectContaining({ warmUps: 1, misses: 1 }),
    ]);
  });

  it("leaves requests without a prompt cache out of the counts and names their model", () => {
    const gpt = { readTokens: 0, writeTokens: 0, uncachedTokens: 95_000, model: "gpt-6.1-terra" };
    const insights = summarize({
      requests: [
        request(0, "turn", 50, FRESH),
        request(1, "turn", 95, gpt),
        request(2, "turn", 95),
      ],
    });
    expect(insights.totals).toMatchObject({ requests: 1, hits: 1, misses: 0 });
    expect(insights.withoutCache).toEqual({ requests: 1, models: ["gpt-6.1-terra"] });
  });

  it("does not call a switch between two models without a prompt cache growth", () => {
    const other = (model: string, tokens: number) => ({
      readTokens: 0,
      writeTokens: 0,
      uncachedTokens: tokens,
      model,
    });
    const insights = summarize({
      requests: [
        request(0, "turn", 0, other("gpt-6.1-terra", 90_000)),
        request(1, "turn", 0, other("gemini-4-neon", 120_000)),
        request(2, "request", 0, other("gemini-4-neon", 125_000)),
      ],
    });
    expect(insights.growth.jumps.map((jump) => jump.addedTokens)).toEqual([5_000]);
  });

  it("does not know the size after a compaction until a request reports it", () => {
    const noUsage = { readTokens: 0, writeTokens: 0, uncachedTokens: 0 };
    const insights = summarize({
      compactions: [
        { at: new Date(T0 + 2 * MINUTE).toISOString(), trigger: "manual", preTokens: 500_000 },
      ],
      requests: [
        request(1, "turn", 500),
        request(3, "turn", 0, { ...noUsage, afterCompaction: true }),
        request(5, "request", 40),
      ],
    });
    expect(insights.compactions[0]).toMatchObject({ beforeTokens: 500_000, afterTokens: 40_000 });
    const slotAt = (minute: number) =>
      insights.slots.find((slot) => slot.startMs === T0 + minute * MINUTE);
    expect(slotAt(3)?.contextTokens).toBeUndefined();
    expect(insights.growth.jumps).toEqual([]);
  });

  it("shows work without a prompt cache, and judges the cache without it", () => {
    const gpt = { readTokens: 0, writeTokens: 0, model: "gpt-6.1-terra" };
    const insights = summarize(
      {
        requests: [
          request(0, "turn", 50, FRESH),
          request(3, "warm-up", 50),
          request(20, "turn", 0, { ...gpt, uncachedTokens: 90_000 }),
          request(21, "request", 0, { ...gpt, uncachedTokens: 95_000 }),
          request(22, "request", 0, { ...gpt, uncachedTokens: 0 }),
          request(40, "turn", 60, { gapMs: 37 * MINUTE }),
        ],
      },
      { cacheWindowMs: 5 * MINUTE },
    );
    const slotAt = (minute: number) =>
      insights.slots.find((slot) => slot.startMs === T0 + minute * MINUTE);
    // The agent worked, and its context was that large.
    expect(slotAt(20)).toMatchObject({ contextTokens: 90_000, activeMs: MINUTE });
    expect(slotAt(22)?.contextTokens).toBe(95_000);
    expect(insights.totals.peakContextTokens).toBe(95_000);
    expect(insights.gaps.reduce((sum, gap) => sum + gap.count, 0)).toBe(2);
    // Two providers count one context differently, so only the growth inside each is growth.
    expect(insights.growth.jumps.map((jump) => jump.addedTokens)).toEqual([5_000]);
    // The bars count what the totals count, plus the session's first request.
    const counted = insights.slots.reduce(
      (sum, slot) => sum + (slot.requests ?? 0) + (slot.warmUps ?? 0),
      0,
    );
    expect(counted).toBe(insights.totals.requests + 1);
    expect(insights.cost.payback).toMatchObject({ kept: 1, lapsed: 0 });
    // To the cache it was one gap of 40 minutes, not two of 20.
    expect(insights.strategies.map((entry) => [entry.key, entry.covered, entry.gaps])).toEqual([
      ["5m", 0, 1],
      ["5m-warm", 1, 1],
      ["1h", 1, 1],
      ["1h-warm", 1, 1],
    ]);
  });
});
