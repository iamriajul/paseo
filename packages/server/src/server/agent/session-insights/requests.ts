import {
  isAvoidablePromptCacheMiss,
  isUncountedPromptCacheRequest,
  type PromptCacheHistoryEntry,
} from "@getpaseo/protocol/agent-cache-warm";
import type { AgentInsightsRequestsListResponseMessage } from "@getpaseo/protocol/messages";
import type { SessionRequestFilter } from "@getpaseo/protocol/session-insights";
import type { PromptCacheJournalHistory } from "../prompt-cache-journal.js";
import { indexSwitchMisses, indexWarmUpStops } from "./miss-causes.js";

/** The most one answer carries, whatever limit a client asks for. */
const MAX_REQUESTS = 600;

export type SessionRequests = Pick<
  AgentInsightsRequestsListResponseMessage["payload"],
  "requests" | "total" | "openWarmUpStop"
>;

function matchesFilter(entry: PromptCacheHistoryEntry, filter: SessionRequestFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "misses":
      return isAvoidablePromptCacheMiss(entry);
    case "warm-ups":
      return entry.kind === "warm-up";
    case "turns":
      return entry.kind === "turn";
  }
}

/** The newest requests of a range, each with what cost it the cache. */
export function listSessionRequests(input: {
  history: PromptCacheJournalHistory;
  fromMs?: number;
  toMs?: number;
  cacheWindowMs: number;
  filter: SessionRequestFilter;
  limit: number;
}): SessionRequests {
  const { history } = input;
  const fromMs = input.fromMs ?? Number.NEGATIVE_INFINITY;
  const toMs = input.toMs ?? Number.POSITIVE_INFINITY;
  const matching = history.requests.filter((entry) => {
    const atMs = Date.parse(entry.at);
    return (
      atMs >= fromMs &&
      atMs < toMs &&
      !isUncountedPromptCacheRequest(entry) &&
      matchesFilter(entry, input.filter)
    );
  });
  const switches = indexSwitchMisses(history.accounts);
  const stops = indexWarmUpStops({
    requests: history.requests,
    stops: history.warmUpStops,
    cacheWindowMs: input.cacheWindowMs,
  });
  const limit = Math.min(MAX_REQUESTS, Math.max(0, Math.floor(input.limit)));
  const newest = matching.slice(matching.length - Math.min(limit, matching.length)).toReversed();
  const requests: SessionRequests["requests"] = [];
  for (const entry of newest) {
    const row: SessionRequests["requests"][number] = { entry };
    const switchedAccount = switches.get(entry.at);
    const warmUpStop = stops.byRequest.get(entry.at);
    if (switchedAccount) row.switchedAccount = switchedAccount;
    if (warmUpStop) row.warmUpStop = warmUpStop;
    requests.push(row);
  }
  return {
    requests,
    total: matching.length,
    ...(stops.latestOpen ? { openWarmUpStop: stops.latestOpen } : {}),
  };
}
