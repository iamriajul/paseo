import {
  isAvoidablePromptCacheMiss,
  type CacheWarmStop,
  type GatewayAccountChange,
  type PromptCacheHistoryEntry,
} from "@getpaseo/protocol/agent-cache-warm";

/** The account change each missed request was charged to, keyed by the request's `at`. */
export function indexSwitchMisses(
  accounts: readonly GatewayAccountChange[],
): ReadonlyMap<string, GatewayAccountChange> {
  return new Map(
    accounts.flatMap((change) => (change.missAt ? [[change.missAt, change] as const] : [])),
  );
}

/**
 * The stop behind each expired miss, keyed by the request's `at`: the latest stop journaled in
 * the gap before it. A stop after the session's last request is still waiting for that request;
 * `latestOpen` returns it so insights can say why the cache is expiring now.
 */
export function indexWarmUpStops(input: {
  requests: readonly PromptCacheHistoryEntry[];
  stops: readonly CacheWarmStop[];
  cacheWindowMs: number;
}): { byRequest: ReadonlyMap<string, CacheWarmStop>; latestOpen: CacheWarmStop | null } {
  const byRequest = new Map<string, CacheWarmStop>();
  if (input.stops.length === 0) return { byRequest, latestOpen: null };
  const stops = [...input.stops].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  for (const entry of input.requests) {
    if (entry.gapMs === null || entry.gapMs <= input.cacheWindowMs) continue;
    if (!isAvoidablePromptCacheMiss(entry)) continue;
    const endMs = Date.parse(entry.at);
    const startMs = endMs - entry.gapMs;
    const stop = stops.findLast((candidate) => {
      const atMs = Date.parse(candidate.at);
      return atMs >= startMs && atMs <= endMs;
    });
    if (stop) byRequest.set(entry.at, stop);
  }
  const lastAt = input.requests.at(-1)?.at;
  const newest = stops.at(-1) ?? null;
  const latestOpen =
    newest && (!lastAt || Date.parse(newest.at) > Date.parse(lastAt)) ? newest : null;
  return { byRequest, latestOpen };
}
