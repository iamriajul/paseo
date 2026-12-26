import { describe, expect, it } from "vitest";
import {
  DEFAULT_CACHE_WARM_PING_PROMPT,
  resolvePromptCacheWindows,
  resolveCacheWarmEnabled,
  resolvePromptCacheAnchorMs,
  promptCacheHitRatio,
  isCacheWarmPrompt,
  isCacheWarmReply,
  isClaudeModel,
  recordPromptCacheRequest,
  visiblePromptCacheMisses,
  recordPromptCacheCompaction,
  recordPromptCacheRewind,
  isPromptCacheHit,
  isUncountedPromptCacheRequest,
  isAvoidablePromptCacheMiss,
  resolveCacheAutoCompactEnabled,
  lastTurnWasCompaction,
  PROMPT_CACHE_HISTORY_LIMIT,
  type AgentPromptCacheState,
  type PromptCacheHistoryEntry,
  type PromptCacheRequestSample,
  findGatewaySwitchMiss,
  type PromptCacheHistoryEntry as GatewaySwitchEntry,
} from "./agent-cache-warm.js";

function readPreviousInputTokens(entry: PromptCacheHistoryEntry): number | undefined {
  return entry.previousInputTokens;
}

function entryKind(entry: { kind: string }): string {
  return entry.kind;
}

describe("agent-cache-warm protocol utilities", () => {
  it("resolves the 1h window: warm at 58m, 12-ping cap", () => {
    expect(resolvePromptCacheWindows("1h")).toEqual({
      cacheWindowMs: 60 * 60 * 1000,
      warmIntervalMs: 58 * 60 * 1000,
      maxConsecutivePings: 12,
    });
  });

  it("resolves the 5m window: warm at 4m, 10-ping cap", () => {
    expect(resolvePromptCacheWindows("5m")).toEqual({
      cacheWindowMs: 5 * 60 * 1000,
      warmIntervalMs: 240 * 1000,
      maxConsecutivePings: 10,
    });
  });

  it("has no window for Automatic, because Claude Code picks the TTL out of sight", () => {
    expect(resolvePromptCacheWindows("default")).toBeNull();
    expect(resolvePromptCacheWindows(undefined)).toBeNull();
    expect(resolvePromptCacheWindows("15m")).toBeNull();
  });

  it("enables warm-up only for an explicit window; 5m defaults on, 1h defaults off", () => {
    expect(resolveCacheWarmEnabled({ promptCacheTtl: "5m", explicitValue: undefined })).toBe(true);
    expect(resolveCacheWarmEnabled({ promptCacheTtl: "1h", explicitValue: undefined })).toBe(false);
    expect(resolveCacheWarmEnabled({ promptCacheTtl: "1h", explicitValue: true })).toBe(true);
    expect(resolveCacheWarmEnabled({ promptCacheTtl: "5m", explicitValue: false })).toBe(false);
    expect(resolveCacheWarmEnabled({ promptCacheTtl: "default", explicitValue: true })).toBe(false);
    expect(resolveCacheWarmEnabled({ promptCacheTtl: undefined, explicitValue: true })).toBe(false);
  });

  it("anchors on the latest request start, falling back to turn end", () => {
    const lastResponseAt = "2026-10-27T10:05:00.000Z";
    const sample = {
      at: "2026-10-27T10:02:00.000Z",
      turnId: "t1",
      isWarmPing: false,
      readTokens: 1,
      writeTokens: 0,
      uncachedTokens: 0,
    };
    expect(
      resolvePromptCacheAnchorMs({
        promptCache: { lastRequest: sample, turnFirstRequest: sample },
        lastResponseAt,
      }),
    ).toBe(Date.parse(sample.at));
    expect(resolvePromptCacheAnchorMs({ lastResponseAt })).toBe(Date.parse(lastResponseAt));
    expect(resolvePromptCacheAnchorMs({})).toBeNull();
  });

  it("computes the share of input served from cache", () => {
    expect(promptCacheHitRatio({ readTokens: 90, writeTokens: 8, uncachedTokens: 2 })).toBe(0.9);
    expect(promptCacheHitRatio({ readTokens: 0, writeTokens: 0, uncachedTokens: 0 })).toBeNull();
  });

  it("detects cache warm prompt correctly", () => {
    expect(isCacheWarmPrompt(DEFAULT_CACHE_WARM_PING_PROMPT)).toBe(true);
    expect(isCacheWarmPrompt(`  ${DEFAULT_CACHE_WARM_PING_PROMPT} \n `)).toBe(true);
    expect(isCacheWarmPrompt("Hello, what is the weather?")).toBe(false);
    expect(isCacheWarmPrompt(null)).toBe(false);
    expect(isCacheWarmPrompt(undefined)).toBe(false);
  });

  it("detects cache warm ok replies correctly", () => {
    expect(isCacheWarmReply("ok")).toBe(true);
    expect(isCacheWarmReply("OK")).toBe(true);
    expect(isCacheWarmReply("ok.")).toBe(true);
    expect(isCacheWarmReply("ok!")).toBe(true);
    expect(isCacheWarmReply("  ok  \n")).toBe(true);
    expect(isCacheWarmReply("I did the changes as requested.")).toBe(false);
    expect(isCacheWarmReply(null)).toBe(false);
    expect(isCacheWarmReply(undefined)).toBe(false);
  });

  describe("isClaudeModel", () => {
    it("identifies first-party Claude models", () => {
      expect(isClaudeModel("claude-opus-5-5")).toBe(true);
      expect(isClaudeModel("claude-sonnet-5-5")).toBe(true);
      expect(isClaudeModel("claude-haiku-5-5")).toBe(true);
      expect(isClaudeModel("Claude-3-7-Sonnet")).toBe(true);
      expect(isClaudeModel("claude-3-5-haiku-20241022")).toBe(true);
      expect(isClaudeModel("openrouter/anthropic/claude-opus-4-8")).toBe(true);
      expect(isClaudeModel("anthropic/claude-3-7-sonnet")).toBe(true);
      expect(isClaudeModel("us.anthropic.claude-opus-4-7[1m]")).toBe(true);
      expect(isClaudeModel("opus")).toBe(true);
      expect(isClaudeModel("sonnet")).toBe(true);
      expect(isClaudeModel("haiku")).toBe(true);
      expect(isClaudeModel("fable")).toBe(true);
      expect(isClaudeModel(null)).toBe(true);
      expect(isClaudeModel(undefined)).toBe(true);
      expect(isClaudeModel("")).toBe(true);
    });

    it("rejects non-Claude models", () => {
      expect(isClaudeModel("gemini-3.8-flash-high")).toBe(false);
      expect(isClaudeModel("openrouter/google/gemini-2.0-flash")).toBe(false);
      expect(isClaudeModel("codex-auto-review")).toBe(false);
      expect(isClaudeModel("gpt-6-luna")).toBe(false);
      expect(isClaudeModel("qwen3.8-max")).toBe(false);
      expect(isClaudeModel("glm-5.3")).toBe(false);
      expect(isClaudeModel("claude-fable-5-dd-hsalf-3.5-mlg")).toBe(false);
    });
  });

  describe("recordPromptCacheRequest", () => {
    const minute = 60_000;
    function request(
      atMinutes: number,
      turnId: string,
      options: { isWarmPing?: boolean; readTokens?: number } = {},
    ): PromptCacheRequestSample {
      return {
        at: new Date(atMinutes * minute).toISOString(),
        turnId,
        isWarmPing: options.isWarmPing ?? false,
        readTokens: options.readTokens ?? 900,
        writeTokens: 100,
        uncachedTokens: 0,
      };
    }
    function replay(samples: PromptCacheRequestSample[]): AgentPromptCacheState | undefined {
      return samples.reduce<AgentPromptCacheState | undefined>(
        (state, sample) => recordPromptCacheRequest(state, sample),
        undefined,
      );
    }

    function timing(state: AgentPromptCacheState | undefined) {
      return state?.history?.map(({ kind, gapMs, awayMs }) => ({ kind, gapMs, awayMs }));
    }

    it("measures the request after a fork warm-up against the agent's own context, not the fork's", () => {
      // A real Opus 5.5 session (5m window): the fork read the agent's prefix and wrote a tail of
      // its own; the agent's next request read the whole prefix and wrote only its new message.
      const tokens = (read: number, write: number) => ({
        readTokens: read,
        writeTokens: write,
        uncachedTokens: 2,
      });
      const at = (seconds: number) => new Date(Date.UTC(2026, 10, 9, 7, 28) + seconds * 1000);
      const agent = { at: at(0).toISOString(), turnId: "t1", isWarmPing: false };
      const state = replay([
        { ...agent, ...tokens(622_000, 1_727) },
        {
          at: at(251).toISOString(),
          turnId: null,
          isWarmPing: true,
          forkWarmUp: true,
          ...tokens(623_727, 27_817),
        },
        { at: at(258).toISOString(), turnId: "t2", isWarmPing: false, ...tokens(623_727, 967) },
      ]);
      const [, fork, next] = state?.history ?? [];
      expect(fork).toMatchObject({ kind: "warm-up", previousInputTokens: 623_729 });
      expect(next).toMatchObject({ kind: "turn", previousInputTokens: 623_729 });
      expect(isPromptCacheHit(next!)).toBe(true);
      expect(state?.totals).toEqual({ requests: 2, hits: 2, misses: 0 });
      expect(state?.contextInputTokens).toBe(624_696);
    });

    it("leaves requests with no prompt cache out of every count and keeps the cache on Claude's", () => {
      // Claude Code ran GPT through CLIProxyAPI for a turn, then the user switched back to Opus:
      // the GPT requests read and wrote nothing (the journal recorded 659 of them that way).
      const at = (minutes: number) => new Date(Date.UTC(2026, 10, 9, 7, 0) + minutes * minute);
      const opus = { isWarmPing: false, model: "claude-opus-5-5" };
      const gpt = { isWarmPing: false, model: "gpt-6.1-terra", readTokens: 0, writeTokens: 0 };
      const state = replay([
        {
          ...opus,
          at: at(0).toISOString(),
          turnId: "t1",
          readTokens: 0,
          writeTokens: 80_000,
          uncachedTokens: 2,
        },
        { ...gpt, at: at(2).toISOString(), turnId: "t2", uncachedTokens: 95_000 },
        { ...gpt, at: at(3).toISOString(), turnId: "t2", uncachedTokens: 99_000 },
        {
          ...opus,
          at: at(4).toISOString(),
          turnId: "t3",
          readTokens: 80_000,
          writeTokens: 19_500,
          uncachedTokens: 2,
        },
      ]);
      const [, firstGpt, secondGpt, back] = state?.history ?? [];
      expect(firstGpt).toMatchObject({ kind: "turn", model: "gpt-6.1-terra" });
      expect(secondGpt).toMatchObject({ kind: "request", model: "gpt-6.1-terra" });
      expect(isUncountedPromptCacheRequest(firstGpt!)).toBe(true);
      expect(isAvoidablePromptCacheMiss(secondGpt!)).toBe(false);
      // Back on Opus: measured against Opus's own context and cache clock, not GPT's.
      expect(back).toMatchObject({ kind: "turn", gapMs: 4 * minute, previousInputTokens: 80_002 });
      expect(isPromptCacheHit(back!)).toBe(true);
      expect(state?.totals).toEqual({ requests: 1, hits: 1, misses: 0 });
    });

    it("keeps the countdown and context on the latest request that had a prompt cache", () => {
      const at = (minutes: number) => new Date(Date.UTC(2026, 10, 9, 7, 0) + minutes * minute);
      const state = replay([
        {
          at: at(0).toISOString(),
          turnId: "t1",
          isWarmPing: false,
          readTokens: 0,
          writeTokens: 80_000,
          uncachedTokens: 2,
        },
        {
          at: at(2).toISOString(),
          turnId: "t2",
          isWarmPing: false,
          model: "gpt-6.1-terra",
          readTokens: 0,
          writeTokens: 0,
          uncachedTokens: 95_000,
        },
      ]);
      expect(resolvePromptCacheAnchorMs({ promptCache: state })).toBe(at(0).getTime());
      expect(state?.contextInputTokens).toBe(80_002);
      expect(state?.lastActivityAt).toBe(at(2).toISOString());
    });

    it("treats a session begun without a prompt cache as fresh when Claude first writes", () => {
      const at = (minutes: number) => new Date(Date.UTC(2026, 10, 9, 7, 0) + minutes * minute);
      const gptOnly = replay([
        {
          at: at(0).toISOString(),
          turnId: "t1",
          isWarmPing: false,
          model: "gemini-3.8-flash-high",
          readTokens: 0,
          writeTokens: 0,
          uncachedTokens: 40_000,
        },
      ]);
      expect(resolvePromptCacheAnchorMs({ promptCache: gptOnly })).toBeNull();
      const state = replay([
        {
          at: at(0).toISOString(),
          turnId: "t1",
          isWarmPing: false,
          model: "gemini-3.8-flash-high",
          readTokens: 0,
          writeTokens: 0,
          uncachedTokens: 40_000,
        },
        {
          at: at(1).toISOString(),
          turnId: "t2",
          isWarmPing: false,
          model: "claude-opus-5-5",
          readTokens: 12_000,
          writeTokens: 30_000,
          uncachedTokens: 2,
        },
      ]);
      expect(state?.history?.at(-1)).toMatchObject({ kind: "turn", gapMs: null });
      expect(state?.totals).toEqual({ requests: 0, hits: 0, misses: 0 });
    });

    it("keeps measuring against the agent's context across a run of fork warm-ups", () => {
      const fork = (minutes: number): PromptCacheRequestSample => ({
        ...request(minutes, "ignored", { isWarmPing: true, readTokens: 1_000 }),
        turnId: null,
        forkWarmUp: true,
        writeTokens: 300,
      });
      const state = replay([
        request(0, "t1", { readTokens: 900 }),
        fork(4),
        fork(8),
        request(9, "t2", { readTokens: 1_000 }),
      ]);
      expect(state?.history?.map(readPreviousInputTokens)).toEqual([
        undefined,
        1_000,
        1_000,
        1_000,
      ]);
      expect(state?.totals?.misses).toBe(0);
    });

    it("still measures the request after a ping warm-up against the ping, which joined the context", () => {
      const state = replay([
        request(0, "t1", { readTokens: 900 }),
        request(4, "ping-turn", { isWarmPing: true, readTokens: 1_000 }),
        request(5, "t2", { readTokens: 1_100 }),
      ]);
      expect(state?.history?.[2]?.previousInputTokens).toBe(1_100);
    });

    it("keeps each request's model and write TTL so it can be priced on its own", () => {
      const state = replay([
        { ...request(0, "t1"), model: "claude-opus-5-5", writeTtl: "1h" },
        { ...request(1, "t1"), model: "claude-haiku-5-5" },
      ]);
      expect(state?.history?.[0]).toMatchObject({ model: "claude-opus-5-5", writeTtl: "1h" });
      expect(state?.history?.[1]?.model).toBe("claude-haiku-5-5");
      expect(state?.history?.[1]).not.toHaveProperty("writeTtl");
    });

    it("records every request with its gap, and a turn's time away since real activity", () => {
      const state = replay([
        request(0, "t1"),
        request(1, "t1"),
        request(5.5, "p1", { isWarmPing: true }),
        request(10, "p2", { isWarmPing: true }),
        request(12, "t2", { readTokens: 0 }),
        request(13, "t2"),
      ]);
      expect(timing(state)).toEqual([
        { kind: "turn", gapMs: null, awayMs: undefined },
        { kind: "request", gapMs: minute, awayMs: undefined },
        { kind: "warm-up", gapMs: 4.5 * minute, awayMs: undefined },
        { kind: "warm-up", gapMs: 4.5 * minute, awayMs: undefined },
        { kind: "turn", gapMs: 2 * minute, awayMs: 11 * minute },
        { kind: "request", gapMs: minute, awayMs: undefined },
      ]);
      expect(state?.history?.[4]?.readTokens).toBe(0);
      expect(state?.turnFirstRequest.turnId).toBe("t2");
    });

    it("keeps a warm-up out of the turn it lands in", () => {
      const state = replay([
        request(0, "t1"),
        request(4, "", { isWarmPing: true }),
        request(6, "t1"),
      ]);
      expect(timing(state)?.map(entryKind)).toEqual(["turn", "warm-up", "request"]);
      expect(state?.turnFirstRequest.at).toBe(new Date(0).toISOString());
    });

    it("keeps only the latest prompts", () => {
      const samples: PromptCacheRequestSample[] = [];
      for (let index = 0; index < PROMPT_CACHE_HISTORY_LIMIT + 5; index += 1) {
        samples.push(request(index, `t${index}`));
      }
      const history = replay(samples)?.history ?? [];
      expect(history).toHaveLength(PROMPT_CACHE_HISTORY_LIMIT);
      expect(history.at(-1)?.at).toBe(samples.at(-1)?.at);
    });

    it("tallies the whole session after the window rolls off", () => {
      const samples: PromptCacheRequestSample[] = [request(0, "t0", { readTokens: 0 })];
      for (let index = 1; index < PROMPT_CACHE_HISTORY_LIMIT + 10; index += 1) {
        samples.push(request(index, `t${index}`, { readTokens: index % 10 === 0 ? 0 : 900 }));
      }
      // The first request has no cache to read, so only the later cold ones count as misses.
      expect(replay(samples)?.totals).toEqual({
        // Every request but the first, which has nothing to hit.
        requests: PROMPT_CACHE_HISTORY_LIMIT + 9,
        hits: PROMPT_CACHE_HISTORY_LIMIT + 10 - 4,
        misses: 3,
      });
    });

    it("does not count the write after a compaction as a miss", () => {
      const beforeCompaction = replay([request(0, "t1"), request(1, "t1")]);
      const compacted = recordPromptCacheCompaction(beforeCompaction, {
        at: new Date(2 * minute).toISOString(),
        trigger: "manual",
        atIdleCap: true,
      });
      const after = recordPromptCacheRequest(compacted, request(3, "t2", { readTokens: 0 }));
      expect(after.history?.at(-1)?.afterCompaction).toBe(true);
      expect(after.totals?.misses).toBe(0);
      expect(after.compactions).toHaveLength(1);

      const next = recordPromptCacheRequest(after, request(4, "t3", { readTokens: 0 }));
      expect(next.history?.at(-1)?.afterCompaction).toBeUndefined();
      expect(next.totals?.misses).toBe(1);
    });

    it("counts misses since the user cleared them while the totals keep the session's", () => {
      const missed = replay([request(0, "t1"), request(1, "t2", { readTokens: 0 })]);
      expect(missed?.totals?.misses).toBe(1);
      const cleared: AgentPromptCacheState = {
        ...missed!,
        missesCleared: { at: new Date(2 * minute).toISOString(), misses: 1 },
      };
      expect(visiblePromptCacheMisses(cleared.totals!, cleared.missesCleared)).toBe(0);

      // A later request keeps the baseline, so only the new miss shows.
      const next = recordPromptCacheRequest(cleared, request(3, "t3", { readTokens: 0 }));
      expect(next.missesCleared).toEqual(cleared.missesCleared);
      expect(next.totals?.misses).toBe(2);
      expect(visiblePromptCacheMisses(next.totals!, next.missesCleared)).toBe(1);
    });

    it("seeds totals from the snapshot window of a record written before totals existed", () => {
      const legacy = replay([request(0, "t1"), request(10, "t2", { readTokens: 0 })]);
      const { totals: _dropped, ...withoutTotals } = legacy as AgentPromptCacheState;
      const next = recordPromptCacheRequest(withoutTotals, request(11, "t2"));
      expect(next.totals).toEqual({ requests: 2, hits: 1, misses: 1 });
    });
  });

  describe("what counts as a miss", () => {
    const minute = 60_000;
    function tokens(readTokens: number, writeTokens: number, uncachedTokens = 0) {
      return { readTokens, writeTokens, uncachedTokens };
    }
    function at(
      minutes: number,
      turnId: string,
      input: ReturnType<typeof tokens>,
    ): PromptCacheRequestSample {
      return { at: new Date(minutes * minute).toISOString(), turnId, isWarmPing: false, ...input };
    }

    it("does not count the agent's first request, even when it writes the whole context", () => {
      const state = recordPromptCacheRequest(undefined, at(0, "t1", tokens(0, 53_000, 2)));
      expect(state.history?.[0]).toMatchObject({ gapMs: null });
      expect(state.history?.[0]?.previousInputTokens).toBeUndefined();
      expect(isPromptCacheHit(state.history?.[0] as PromptCacheHistoryEntry)).toBe(false);
      expect(state.totals).toEqual({ requests: 0, hits: 0, misses: 0 });
    });

    it("counts appended tool output as written, so reading the whole previous context is a hit", () => {
      const first = recordPromptCacheRequest(undefined, at(0, "t1", tokens(0, 60_000)));
      const state = recordPromptCacheRequest(first, at(0.1, "t1", tokens(59_900, 137_000, 2)));
      expect(state.history?.[1]).toMatchObject({ previousInputTokens: 60_000 });
      expect(state.totals).toEqual({ requests: 1, hits: 1, misses: 0 });
    });

    it("counts a return after expiry as a miss, even when it reads only the shared system prefix", () => {
      const first = recordPromptCacheRequest(undefined, at(0, "t1", tokens(0, 56_000)));
      const state = recordPromptCacheRequest(first, at(16, "t2", tokens(38_000, 18_000)));
      expect(state.history?.[1]).toMatchObject({
        kind: "turn",
        gapMs: 16 * minute,
        previousInputTokens: 56_000,
      });
      expect(state.totals).toEqual({ requests: 1, hits: 0, misses: 1 });
    });

    it("measures a native fork's first request against the context it inherited", () => {
      const inherited = { at: new Date(0).toISOString(), inputTokens: 60_000 };
      const state = recordPromptCacheRequest(
        undefined,
        at(0.1, "t1", tokens(59_900, 137_000, 2)),
        inherited,
      );
      expect(state.history?.[0]).toMatchObject({
        kind: "turn",
        gapMs: 6_000,
        previousInputTokens: 60_000,
      });
      expect(state.totals).toEqual({ requests: 1, hits: 1, misses: 0 });
    });

    it("counts a native fork's first request as a miss when the inherited cache had expired", () => {
      const inherited = { at: new Date(0).toISOString(), inputTokens: 60_000 };
      const state = recordPromptCacheRequest(undefined, at(16, "t1", tokens(0, 62_000)), inherited);
      expect(state.totals).toEqual({ requests: 1, hits: 0, misses: 1 });
    });

    it("does not count the first request after a compaction, even within the same turn", () => {
      const first = recordPromptCacheRequest(undefined, at(0, "t1", tokens(0, 56_000)));
      const compacted = recordPromptCacheCompaction(first, {
        at: new Date(0.5 * minute).toISOString(),
        trigger: "auto",
      });
      const state = recordPromptCacheRequest(compacted, at(0.6, "t1", tokens(0, 50_000)));
      expect(state.history?.[1]).toMatchObject({ kind: "request", afterCompaction: true });
      expect(isUncountedPromptCacheRequest(state.history?.[1] as PromptCacheHistoryEntry)).toBe(
        true,
      );
      expect(state.totals).toEqual({ requests: 0, hits: 0, misses: 0 });
    });

    it("counts a later user prompt after a compaction as usual", () => {
      const first = recordPromptCacheRequest(undefined, at(0, "t1", tokens(0, 56_000)));
      const compacted = recordPromptCacheCompaction(first, {
        at: new Date(0.5 * minute).toISOString(),
        trigger: "auto",
      });
      const continued = recordPromptCacheRequest(compacted, at(0.6, "t1", tokens(0, 50_000)));
      const later = recordPromptCacheRequest(continued, at(16, "t2", tokens(0, 50_000)));
      expect(later.history?.[2]).toMatchObject({ kind: "turn", previousInputTokens: 50_000 });
      expect(later.history?.[2]?.afterCompaction).toBeUndefined();
      expect(later.totals).toEqual({ requests: 1, hits: 0, misses: 1 });
    });
  });

  describe("resolveCacheAutoCompactEnabled", () => {
    it("takes the agent's own choice over the host default, which starts off", () => {
      expect(
        resolveCacheAutoCompactEnabled({ explicitValue: undefined, hostDefault: undefined }),
      ).toBe(false);
      expect(resolveCacheAutoCompactEnabled({ explicitValue: undefined, hostDefault: true })).toBe(
        true,
      );
      expect(resolveCacheAutoCompactEnabled({ explicitValue: false, hostDefault: true })).toBe(
        false,
      );
      expect(resolveCacheAutoCompactEnabled({ explicitValue: true, hostDefault: false })).toBe(
        true,
      );
    });
  });

  describe("after a compaction", () => {
    const sample: PromptCacheRequestSample = {
      at: "2026-11-06T10:00:00.000Z",
      turnId: "turn-1",
      isWarmPing: false,
      readTokens: 1000,
      writeTokens: 0,
      uncachedTokens: 0,
    };
    function stateWith(
      compaction: { at: string; atIdleCap?: boolean },
      lastActivityAt: string,
    ): AgentPromptCacheState {
      return {
        lastRequest: sample,
        turnFirstRequest: sample,
        lastActivityAt,
        compactions: [{ trigger: "manual", ...compaction }],
      };
    }

    it("holds until the agent's next request of its own", () => {
      const compacted = stateWith({ at: "2026-11-06T10:00:05.000Z" }, "2026-11-06T10:00:00.000Z");
      expect(lastTurnWasCompaction(compacted)).toBe(true);
      expect(
        lastTurnWasCompaction({ ...compacted, lastActivityAt: "2026-11-06T10:01:00.000Z" }),
      ).toBe(false);
      expect(lastTurnWasCompaction({ ...compacted, compactions: [] })).toBe(false);
    });
  });
});

describe("inferred cache writes (Codex)", () => {
  function inferred(at: string, readTokens: number, writeTokens: number): PromptCacheRequestSample {
    return {
      at,
      turnId: at,
      isWarmPing: false,
      readTokens,
      writeTokens,
      uncachedTokens: 0,
      writeInferred: true,
    };
  }

  it("keeps the inferred flag on the entry and judges a cold request a miss", () => {
    let state = recordPromptCacheRequest(undefined, inferred("2026-11-23T10:00:00Z", 0, 80_000));
    state = recordPromptCacheRequest(state, inferred("2026-11-23T10:02:00Z", 79_900, 600));
    state = recordPromptCacheRequest(state, inferred("2026-11-23T11:00:00Z", 0, 81_000));

    expect(state.history?.map((entry) => entry.writeInferred)).toEqual([true, true, true]);
    expect(state.history?.map((entry) => isAvoidablePromptCacheMiss(entry))).toEqual([
      false,
      false,
      true,
    ]);
    expect(state.totals).toEqual({ requests: 2, hits: 1, misses: 1 });
  });
});

describe("findGatewaySwitchMiss", () => {
  const FIVE_MINUTES_MS = 5 * 60 * 1000;
  function entry(at: string, hit: boolean): GatewaySwitchEntry {
    return {
      at,
      kind: "request",
      readTokens: hit ? 9_000 : 0,
      writeTokens: hit ? 100 : 9_000,
      uncachedTokens: 5,
      gapMs: 3_000,
      previousInputTokens: 9_000,
    };
  }

  it("charges the first request at or after the switch when it missed", () => {
    const requests = [entry("2026-11-07T01:00:00Z", true), entry("2026-11-07T01:05:01Z", false)];
    expect(findGatewaySwitchMiss(requests, "2026-11-07T01:05:00Z", FIVE_MINUTES_MS)).toBe(
      "2026-11-07T01:05:01Z",
    );
  });

  it("allows the daemon's record to read slightly before the Gateway's switch time", () => {
    const requests = [entry("2026-11-07T01:00:00Z", true), entry("2026-11-07T01:04:59Z", false)];
    expect(findGatewaySwitchMiss(requests, "2026-11-07T01:05:00Z", FIVE_MINUTES_MS)).toBe(
      "2026-11-07T01:04:59Z",
    );
  });

  it("charges nothing when the request after the switch still read the cache", () => {
    const requests = [entry("2026-11-07T01:05:01Z", true), entry("2026-11-07T01:06:00Z", false)];
    expect(
      findGatewaySwitchMiss(requests, "2026-11-07T01:05:00Z", FIVE_MINUTES_MS),
    ).toBeUndefined();
  });

  it("charges nothing before a request after the switch is recorded", () => {
    expect(
      findGatewaySwitchMiss(
        [entry("2026-11-07T01:00:00Z", false)],
        "2026-11-07T01:05:00Z",
        FIVE_MINUTES_MS,
      ),
    ).toBeUndefined();
    expect(findGatewaySwitchMiss([], "not a time", FIVE_MINUTES_MS)).toBeUndefined();
  });

  it("leaves a miss after the cache window to the expiry, as the insights do", () => {
    const expired = { ...entry("2026-11-07T01:05:01Z", false), gapMs: FIVE_MINUTES_MS + 1 };
    expect(
      findGatewaySwitchMiss([expired], "2026-11-07T01:05:00Z", FIVE_MINUTES_MS),
    ).toBeUndefined();
    expect(findGatewaySwitchMiss([expired], "2026-11-07T01:05:00Z", 60 * FIVE_MINUTES_MS)).toBe(
      "2026-11-07T01:05:01Z",
    );
  });
});

function replayRequests(samples: PromptCacheRequestSample[]): AgentPromptCacheState | undefined {
  return samples.reduce<AgentPromptCacheState | undefined>(
    (state, sample) => recordPromptCacheRequest(state, sample),
    undefined,
  );
}

describe("a fork warm-up that does not keep the agent's cache", () => {
  const start = Date.UTC(2026, 11, 26, 9, 0);
  const at = (seconds: number) => new Date(start + seconds * 1000).toISOString();
  const own = (seconds: number, read: number, write: number): PromptCacheRequestSample => ({
    at: at(seconds),
    turnId: "t1",
    isWarmPing: false,
    readTokens: read,
    writeTokens: write,
    uncachedTokens: 2,
  });
  const fork = (seconds: number, read: number, write: number): PromptCacheRequestSample => ({
    ...own(seconds, read, write),
    turnId: null,
    isWarmPing: true,
    forkWarmUp: true,
  });
  const missedFlags = (state: AgentPromptCacheState | undefined) =>
    state?.history?.map((entry) => entry.warmUpMissed === true);

  // The journal of 26 Dec 2026: the first fork read only the shared system prefix and wrote the
  // rest to a cache of its own, which every later fork read while the agent's expired.
  const missedRun = () =>
    replayRequests([
      own(0, 364_000, 1_616),
      fork(246, 12_840, 344_483),
      fork(489, 357_323, 0),
      fork(732, 357_323, 0),
    ]);

  it("counts every such fork a miss, the ones that read the wrong cache too", () => {
    const state = missedRun();
    expect(missedFlags(state)).toEqual([false, true, true, true]);
    expect(state?.history?.slice(1).every(isAvoidablePromptCacheMiss)).toBe(true);
    expect(state?.history?.some(isPromptCacheHit)).toBe(false);
    expect(state?.totals).toEqual({ requests: 3, hits: 0, misses: 3 });
  });

  it("leaves the countdown on the last request that touched the agent's cache", () => {
    expect(resolvePromptCacheAnchorMs({ promptCache: missedRun() })).toBe(start);
    const afterGoodFork = replayRequests([
      own(0, 364_000, 1_616),
      fork(240, 365_616, 900),
      fork(480, 12_840, 344_483),
    ]);
    expect(resolvePromptCacheAnchorMs({ promptCache: afterGoodFork })).toBe(Date.parse(at(240)));
  });

  it("keeps a good stretch as hits, a few tokens short included", () => {
    const state = replayRequests([
      own(0, 364_000, 1_616),
      fork(240, 365_616, 900),
      fork(480, 365_532, 111),
    ]);
    expect(missedFlags(state)).toEqual([false, false, false]);
    expect(state?.forkWarmMiss).toBeUndefined();
    expect(state?.totals).toEqual({ requests: 2, hits: 2, misses: 0 });
  });

  it("judges no fork that overlapped the agent's own request", () => {
    // The agent wrote 40k while the fork ran, which the fork could not have read.
    const beside = replayRequests([own(0, 364_000, 1_616), own(240, 365_616, 40_000)]);
    expect(recordPromptCacheRequest(beside, fork(269, 365_616, 900)).forkWarmMiss).toBeUndefined();
    const slowFork = recordPromptCacheRequest(beside, fork(290, 365_616, 900), undefined, {
      forkStartedAt: at(239),
    });
    expect(slowFork.forkWarmMiss).toBeUndefined();
    expect(recordPromptCacheRequest(beside, fork(270, 365_616, 900)).forkWarmMiss).toBeDefined();
  });

  it("judges nothing after a compaction, a rewind or a model change, or on an older record", () => {
    const before = replayRequests([own(0, 364_000, 1_616)])!;
    const cold = fork(290, 12_840, 20_000);
    expect(recordPromptCacheRequest(before, cold).forkWarmMiss).toBeDefined();
    const compacted = recordPromptCacheCompaction(before, { at: at(60), trigger: "manual" });
    expect(recordPromptCacheRequest(compacted, cold).forkWarmMiss).toBeUndefined();
    const rewound = recordPromptCacheRewind(before);
    expect(recordPromptCacheRequest(rewound, cold).forkWarmMiss).toBeUndefined();
    const otherModel = { ...cold, model: "claude-haiku-5-5" };
    expect(recordPromptCacheRequest(before, otherModel).forkWarmMiss).toBeUndefined();
    const { ownRequest: _ownRequest, ...older } = before;
    expect(recordPromptCacheRequest(older, cold).forkWarmMiss).toBeUndefined();
  });

  it("does not blame a fork that renewed the cache after it expired", () => {
    const before = replayRequests([own(0, 364_000, 1_616)])!;
    const late = recordPromptCacheRequest(before, fork(305, 12_840, 352_776));
    expect(late.forkWarmMiss).toBeUndefined();
    // It wrote the agent's cache again, so the countdown starts from it.
    expect(resolvePromptCacheAnchorMs({ promptCache: late })).toBe(Date.parse(at(305)));
    expect(recordPromptCacheRequest(late, fork(545, 365_616, 0)).forkWarmMiss).toBeUndefined();
    // Had it written a cache of its own, the next fork reads that one and falls short.
    expect(recordPromptCacheRequest(late, fork(545, 357_323, 0)).forkWarmMiss).toBeDefined();
    // 26 Dec 2026: forks that sent 39k of an 865k context renewed nothing, however late.
    expect(recordPromptCacheRequest(before, fork(318, 0, 39_671)).forkWarmMiss).toBeDefined();
    const oneHour = replayRequests([{ ...own(0, 364_000, 1_616), writeTtl: "1h" }])!;
    expect(
      recordPromptCacheRequest(oneHour, fork(305, 12_840, 352_776)).forkWarmMiss,
    ).toBeDefined();
  });

  it("remembers the miss until a compaction or a request from a new process", () => {
    const missed = recordPromptCacheRequest(
      replayRequests([own(0, 364_000, 1_616)]),
      fork(246, 12_840, 344_483),
      undefined,
      { runtimeId: "process-1" },
    );
    expect(missed.forkWarmMiss).toEqual({
      at: at(246),
      writeTokens: 344_483,
      runtimeId: "process-1",
    });
    const ping = { ...own(250, 365_616, 40), turnId: "ping", isWarmPing: true };
    const next = (runtimeId: string) =>
      recordPromptCacheRequest(missed, ping, undefined, { runtimeId });
    expect(next("process-1").forkWarmMiss).toEqual(missed.forkWarmMiss);
    expect(next("process-2").forkWarmMiss).toBeUndefined();
    expect(
      recordPromptCacheCompaction(missed, { at: at(260), trigger: "auto" })?.forkWarmMiss,
    ).toBeUndefined();
  });
});
