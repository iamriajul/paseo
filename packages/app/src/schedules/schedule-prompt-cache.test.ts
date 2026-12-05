import { describe, expect, it } from "vitest";
import {
  applyPromptCacheChoice,
  readPromptCacheChoice,
  supportsPromptCacheChoice,
} from "./schedule-prompt-cache";

describe("schedule prompt cache choice", () => {
  it("reads unknown or missing values as Automatic with the default warm-up", () => {
    expect(readPromptCacheChoice(undefined)).toEqual({
      ttl: "default",
      warmUp: null,
      maxPings: null,
    });
    expect(
      readPromptCacheChoice({
        prompt_cache_ttl: "2h",
        cache_warm: "yes",
        cache_warm_max_pings: 99,
      }),
    ).toEqual({
      ttl: "default",
      warmUp: null,
      maxPings: null,
    });
    expect(
      readPromptCacheChoice({
        prompt_cache_ttl: "1h",
        cache_warm: true,
        cache_warm_max_pings: 4,
      }),
    ).toEqual({
      ttl: "1h",
      warmUp: true,
      maxPings: 4,
    });
  });

  it("stores the window's warm-up default explicitly", () => {
    expect(
      applyPromptCacheChoice({
        base: {},
        choice: { ttl: "5m", warmUp: null, maxPings: null },
        supported: true,
      }),
    ).toEqual({ prompt_cache_ttl: "5m", cache_warm: true });
    expect(
      applyPromptCacheChoice({
        base: {},
        choice: { ttl: "1h", warmUp: null, maxPings: null },
        supported: true,
      }),
    ).toEqual({ prompt_cache_ttl: "1h", cache_warm: false });
  });

  it("persists cache_warm_max_pings only when warm-up is active and a custom cap is chosen", () => {
    expect(
      applyPromptCacheChoice({
        base: {},
        choice: { ttl: "5m", warmUp: true, maxPings: 6 },
        supported: true,
      }),
    ).toEqual({ prompt_cache_ttl: "5m", cache_warm: true, cache_warm_max_pings: 6 });
    expect(
      applyPromptCacheChoice({
        base: { cache_warm_max_pings: 6 },
        choice: { ttl: "5m", warmUp: false, maxPings: 6 },
        supported: true,
      }),
    ).toEqual({ prompt_cache_ttl: "5m", cache_warm: false });
    expect(
      applyPromptCacheChoice({
        base: { cache_warm_max_pings: 6 },
        choice: { ttl: "5m", warmUp: true, maxPings: null },
        supported: true,
      }),
    ).toEqual({ prompt_cache_ttl: "5m", cache_warm: true });
  });

  it("drops all cache keys for Automatic or an unsupported model, keeping the rest", () => {
    const base = {
      fast_mode: true,
      prompt_cache_ttl: "5m",
      cache_warm: true,
      cache_warm_max_pings: 8,
    };
    expect(
      applyPromptCacheChoice({
        base,
        choice: { ttl: "default", warmUp: null, maxPings: null },
        supported: true,
      }),
    ).toEqual({ fast_mode: true });
    expect(
      applyPromptCacheChoice({
        base,
        choice: { ttl: "5m", warmUp: true, maxPings: 8 },
        supported: false,
      }),
    ).toEqual({ fast_mode: true });
  });

  it("offers the controls only for first-party Claude models", () => {
    expect(supportsPromptCacheChoice("claude", "claude-opus-5-5")).toBe(true);
    expect(supportsPromptCacheChoice("claude", "glm-5.3")).toBe(false);
    expect(supportsPromptCacheChoice("codex", "claude-opus-5-5")).toBe(false);
  });
});
