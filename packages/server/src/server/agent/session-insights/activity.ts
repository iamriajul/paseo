import {
  FIVE_MINUTE_CACHE_WARM_INTERVAL_MS,
  FIVE_MINUTE_CACHE_WARM_MAX_PINGS,
  FIVE_MINUTE_CACHE_WINDOW_MS,
  ONE_HOUR_CACHE_WARM_INTERVAL_MS,
  ONE_HOUR_CACHE_WARM_MAX_PINGS,
  ONE_HOUR_CACHE_WINDOW_MS,
  promptCacheInputTokens,
  type PromptCacheHistoryEntry,
  type PromptCacheTtl,
} from "@getpaseo/protocol/agent-cache-warm";
import type { RequestPricer } from "@getpaseo/protocol/claude-pricing";
import type { SessionCacheStrategy, SessionIdleGaps } from "@getpaseo/protocol/session-insights";

export interface TimeSpan {
  startMs: number;
  endMs: number;
}

/** The time between the agent's last request and the next turn, and what the cache held then. */
export interface IdleGap extends TimeSpan {
  contextTokens: number;
  model: string | undefined;
}

const GAP_BOUNDS: ReadonlyArray<readonly [SessionIdleGaps["key"], number]> = [
  ["under5m", FIVE_MINUTE_CACHE_WINDOW_MS],
  ["under1h", ONE_HOUR_CACHE_WINDOW_MS],
  ["over1h", Number.POSITIVE_INFINITY],
];

export function countGaps(gaps: readonly IdleGap[]): SessionIdleGaps[] {
  const buckets = GAP_BOUNDS.map(([key]) => ({ key, count: 0, totalMs: 0 }));
  for (const gap of gaps) {
    const ms = gap.endMs - gap.startMs;
    const bucket = buckets[GAP_BOUNDS.findIndex(([, bound]) => ms <= bound)]!;
    bucket.count += 1;
    bucket.totalMs += ms;
  }
  return buckets;
}

/**
 * Splits the session into turns and the idle gaps between them, from its requests. A turn runs
 * from its first request to its last; a warm-up is nobody's work, so it sits inside a gap. Only
 * finished gaps are listed: the idle stretch running now is not one until a turn ends it.
 */
export function splitSessionActivity(input: {
  requests: readonly PromptCacheHistoryEntry[];
  /** The agent is running a turn now. */
  busy: boolean;
  nowMs: number;
}): { turns: TimeSpan[]; gaps: IdleGap[] } {
  const own = input.requests.filter((entry) => entry.kind !== "warm-up");
  const turns: TimeSpan[] = [];
  const gaps: IdleGap[] = [];
  let previous = own[0];
  if (!previous) return { turns, gaps };
  let turnStart = Date.parse(previous.at);
  for (const entry of own.slice(1)) {
    if (entry.kind === "turn") {
      const startMs = Date.parse(previous.at);
      const endMs = Date.parse(entry.at);
      turns.push({ startMs: turnStart, endMs: startMs });
      gaps.push({
        startMs,
        endMs,
        contextTokens: entry.previousInputTokens ?? promptCacheInputTokens(previous),
        model: entry.model ?? previous.model,
      });
      turnStart = endMs;
    }
    previous = entry;
  }
  const lastMs = Date.parse(previous.at);
  turns.push({ startMs: turnStart, endMs: input.busy ? Math.max(lastMs, input.nowMs) : lastMs });
  return { turns, gaps };
}

interface StrategyShape {
  key: SessionCacheStrategy["key"];
  ttl: PromptCacheTtl;
  windowMs: number;
  intervalMs: number;
  maxPings: number;
}

const STRATEGIES: readonly StrategyShape[] = [
  { key: "5m", ttl: "5m", windowMs: FIVE_MINUTE_CACHE_WINDOW_MS, intervalMs: 1, maxPings: 0 },
  {
    key: "5m-warm",
    ttl: "5m",
    windowMs: FIVE_MINUTE_CACHE_WINDOW_MS,
    intervalMs: FIVE_MINUTE_CACHE_WARM_INTERVAL_MS,
    maxPings: FIVE_MINUTE_CACHE_WARM_MAX_PINGS,
  },
  { key: "1h", ttl: "1h", windowMs: ONE_HOUR_CACHE_WINDOW_MS, intervalMs: 1, maxPings: 0 },
  {
    key: "1h-warm",
    ttl: "1h",
    windowMs: ONE_HOUR_CACHE_WINDOW_MS,
    intervalMs: ONE_HOUR_CACHE_WARM_INTERVAL_MS,
    maxPings: ONE_HOUR_CACHE_WARM_MAX_PINGS,
  },
];

function priceTokens(
  price: RequestPricer,
  tokens: { read: number; write: number; ttl: PromptCacheTtl; model: string | undefined },
): number {
  return (
    price({
      at: "",
      kind: "turn",
      readTokens: tokens.read,
      writeTokens: tokens.write,
      uncachedTokens: 0,
      gapMs: null,
      writeTtl: tokens.ttl,
      ...(tokens.model ? { model: tokens.model } : {}),
    }) ?? 0
  );
}

/** New context the session wrote, outside rewrites of what an earlier request had cached. */
function newContextWrites(requests: readonly PromptCacheHistoryEntry[]) {
  const writes: { tokens: number; model: string | undefined }[] = [];
  for (const entry of requests) {
    if (entry.kind === "warm-up") continue;
    const grown =
      entry.kind === "turn" && entry.previousInputTokens !== undefined
        ? Math.max(0, promptCacheInputTokens(entry) - entry.previousInputTokens)
        : entry.writeTokens;
    writes.push({
      tokens: Math.min(grown, entry.writeTokens + entry.uncachedTokens),
      model: entry.model,
    });
  }
  return writes;
}

/**
 * What this session's gaps would have cost under each window, with and without warm-up. Coming
 * back reads the context when the cache is still warm and writes it all again when not; warm-up
 * reads it once per interval up to its cap. Reads inside a turn cost the same under every
 * window, so they are left out; the session's new writes are priced at each window's rate.
 */
export function compareCacheStrategies(input: {
  requests: readonly PromptCacheHistoryEntry[];
  gaps: readonly IdleGap[];
  price: RequestPricer;
}): SessionCacheStrategy[] {
  const writes = newContextWrites(input.requests);
  return STRATEGIES.map((strategy) => {
    let returnsUsd = 0;
    let covered = 0;
    for (const gap of input.gaps) {
      const read = priceTokens(input.price, {
        read: gap.contextTokens,
        write: 0,
        ttl: strategy.ttl,
        model: gap.model,
      });
      const rewrite = priceTokens(input.price, {
        read: 0,
        write: gap.contextTokens,
        ttl: strategy.ttl,
        model: gap.model,
      });
      const gapMs = gap.endMs - gap.startMs;
      const pingsNeeded =
        gapMs <= strategy.windowMs
          ? 0
          : Math.ceil((gapMs - strategy.windowMs) / strategy.intervalMs);
      if (pingsNeeded <= strategy.maxPings) {
        returnsUsd += (pingsNeeded + 1) * read;
        covered += 1;
      } else {
        returnsUsd += strategy.maxPings * read + rewrite;
      }
    }
    const writesUsd = writes.reduce(
      (sum, write) =>
        sum +
        priceTokens(input.price, {
          read: 0,
          write: write.tokens,
          ttl: strategy.ttl,
          model: write.model,
        }),
      0,
    );
    return {
      key: strategy.key,
      totalUsd: returnsUsd + writesUsd,
      covered,
      gaps: input.gaps.length,
    };
  });
}
