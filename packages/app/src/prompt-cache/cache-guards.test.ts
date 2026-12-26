import { describe, expect, test } from "vitest";
import { resolveColdSendGuard, resolveModelSwitchGuard } from "./cache-guards";
import type { PromptCacheView } from "./use-prompt-cache";

const opus = { provider: "claude", modelId: "claude-opus-5-5" };
const warmup: NonNullable<PromptCacheView["warmup"]> = {
  enabled: true,
  plan: { kind: "next-ping", remainingMs: 60_000 },
  pingsUsed: 0,
  maxPings: 12,
  windowMaxPings: 12,
  coverEndsInMs: null,
  totalPings: 0,
};

describe("resolveModelSwitchGuard", () => {
  test("asks while warm-up keeps a live cache", () => {
    expect(
      resolveModelSwitchGuard({
        agent: opus,
        nextModelId: "claude-fable-5-1",
        view: { status: { kind: "warm", remainingMs: 120_000 }, warmup },
      }),
    ).toBe(120_000);
  });

  test("switches at once without warm-up, after expiry, or for the same model", () => {
    const live = { kind: "warm", remainingMs: 120_000 } as const;
    expect(
      resolveModelSwitchGuard({
        agent: opus,
        nextModelId: "claude-fable-5-1",
        view: { status: live, warmup: { ...warmup, enabled: false } },
      }),
    ).toBeNull();
    expect(
      resolveModelSwitchGuard({
        agent: opus,
        nextModelId: "claude-fable-5-1",
        view: { status: { kind: "expired" }, warmup },
      }),
    ).toBeNull();
    expect(
      resolveModelSwitchGuard({
        agent: opus,
        nextModelId: opus.modelId,
        view: { status: live, warmup },
      }),
    ).toBeNull();
  });

  test("never asks for another provider", () => {
    expect(
      resolveModelSwitchGuard({
        agent: { provider: "codex", modelId: "gpt-5.5" },
        nextModelId: "gpt-5.5-mini",
        view: { status: { kind: "warm", remainingMs: 120_000 }, warmup },
      }),
    ).toBeNull();
  });
});

describe("resolveColdSendGuard", () => {
  const cold = {
    agent: opus,
    text: "carry on",
    view: { status: { kind: "expired" as const }, lastTurnCompacted: false },
    question: "smart" as const,
    minContextTokens: 200_000,
    contextTokens: 600_000,
    ttl: "5m" as const,
    canCompactFirst: true,
  };

  test("asks before a large context is written again at full price", () => {
    expect(resolveColdSendGuard(cold)).toBe(true);
  });

  test("sends a context at once when compacting first would save little", () => {
    // 200k on Sonnet: the summary it still has to write is almost half of the context.
    const sonnet = { provider: "claude", modelId: "claude-sonnet-5-6" };
    expect(resolveColdSendGuard({ ...cold, agent: sonnet, contextTokens: 200_000 })).toBe(false);
    expect(resolveColdSendGuard({ ...cold, agent: sonnet, contextTokens: 400_000 })).toBe(true);
  });

  test("never asks below the size the user chose, or without a known cost", () => {
    expect(resolveColdSendGuard({ ...cold, contextTokens: 199_999 })).toBe(false);
    expect(resolveColdSendGuard({ ...cold, minContextTokens: 1_000_000 })).toBe(false);
    expect(resolveColdSendGuard({ ...cold, contextTokens: null })).toBe(false);
    const unpriced = { provider: "claude", modelId: "claude-future-9" };
    expect(resolveColdSendGuard({ ...cold, agent: unpriced })).toBe(false);
  });

  test("does not ask on a host that cannot compact first", () => {
    expect(resolveColdSendGuard({ ...cold, canCompactFirst: false })).toBe(false);
  });

  test("off never asks, and always asks at every expired cache", () => {
    expect(resolveColdSendGuard({ ...cold, question: "off" })).toBe(false);
    expect(resolveColdSendGuard({ ...cold, question: "always", contextTokens: 30_000 })).toBe(true);
  });

  test.each(["smart", "always"] as const)("%s sends at once when nothing is lost", (question) => {
    const warm = {
      status: { kind: "warm" as const, remainingMs: 1_000 },
      lastTurnCompacted: false,
    };
    // The agent works, compacting included: the message joins or follows that turn.
    const busy = { status: { kind: "busy-expired" as const }, lastTurnCompacted: false };
    const compacted = { status: { kind: "expired" as const }, lastTurnCompacted: true };
    for (const view of [warm, busy, compacted]) {
      expect(resolveColdSendGuard({ ...cold, question, view })).toBe(false);
    }
    const haiku = { provider: "claude", modelId: "claude-haiku-5-5" };
    expect(resolveColdSendGuard({ ...cold, question, agent: haiku })).toBe(false);
    expect(resolveColdSendGuard({ ...cold, question, text: " /compact" })).toBe(false);
  });
});
