import equal from "fast-deep-equal";
import type { AgentPromptCacheState } from "@getpaseo/protocol/agent-cache-warm";
import type { AgentMetric, AgentUsage } from "@getpaseo/protocol/agent-types";

interface AgentUpdateValue {
  updatedAt: Date | string;
  lastUsage?: AgentUsage;
  sessionMetrics?: AgentMetric[];
  promptCache?: AgentPromptCacheState;
}

// The daemon reports these without bumping `updatedAt`, so a stale upsert can still carry the
// newest value.
const FIELDS_UPDATED_IN_PLACE = ["lastUsage", "sessionMetrics"] as const;

function timestamp(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function promptCacheLatestAtMs(promptCache: AgentPromptCacheState | undefined): number {
  if (!promptCache) return Number.NEGATIVE_INFINITY;
  let latest = Date.parse(promptCache.lastRequest.at);
  if (!Number.isFinite(latest)) latest = Number.NEGATIVE_INFINITY;
  const candidates = [
    promptCache.compactions?.at(-1)?.at,
    promptCache.missesCleared?.at,
    promptCache.questionClosedAt,
    promptCache.permissionClosed?.at,
  ];
  for (const at of candidates) {
    if (!at) continue;
    const ms = Date.parse(at);
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  return latest;
}

export function acceptAgentDirectoryUpdate<T extends AgentUpdateValue>(
  current: T | undefined,
  incoming: T,
): T {
  if (!current || timestamp(incoming.updatedAt) >= timestamp(current.updatedAt)) return incoming;
  const newer = FIELDS_UPDATED_IN_PLACE.filter(
    (field) => incoming[field] !== undefined && !equal(incoming[field], current[field]),
  );
  const acceptPromptCache =
    incoming.promptCache !== undefined &&
    !equal(incoming.promptCache, current.promptCache) &&
    promptCacheLatestAtMs(incoming.promptCache) >= promptCacheLatestAtMs(current.promptCache);
  if (newer.length === 0 && !acceptPromptCache) return current;
  return {
    ...current,
    ...Object.fromEntries(newer.map((field) => [field, incoming[field]])),
    ...(acceptPromptCache ? { promptCache: incoming.promptCache } : {}),
  };
}
