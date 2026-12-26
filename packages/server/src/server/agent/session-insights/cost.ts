import {
  hasNoPromptCache,
  isPromptCacheHit,
  promptCacheInputTokens,
  type PromptCacheHistoryEntry,
} from "@getpaseo/protocol/agent-cache-warm";
import type { RequestPricer } from "@getpaseo/protocol/claude-pricing";
import type { SessionInsightsCost } from "@getpaseo/protocol/session-insights";

/** The write a hit avoided: its read billed as a write, less the read it paid. */
function avoidedRewriteUsd(entry: PromptCacheHistoryEntry, price: RequestPricer): number {
  const asRead = price(entry);
  const asWrite = price({
    ...entry,
    readTokens: 0,
    writeTokens: entry.writeTokens + entry.readTokens,
  });
  return asRead === null || asWrite === null ? 0 : Math.max(0, asWrite - asRead);
}

/**
 * What warm-up bought. An idle stretch is a run of warm-ups between two requests of the agent's
 * own; it paid off when the request after it read the cache. A request without a prompt cache says
 * nothing about it, so the stretch runs on past one.
 */
export function summarizeWarmUpPayback(input: {
  requests: readonly PromptCacheHistoryEntry[];
  price: RequestPricer;
  cacheWindowMs: number;
  nowMs: number;
}): SessionInsightsCost["payback"] {
  const { price } = input;
  const requests = input.requests.filter((entry) => !hasNoPromptCache(entry));
  const payback: SessionInsightsCost["payback"] = {
    kept: 0,
    savedUsd: 0,
    lapsed: 0,
    lapsedUsd: 0,
    ongoing: false,
  };
  let stretchUsd: number | null = null;
  for (const entry of requests) {
    if (entry.kind === "warm-up") {
      stretchUsd = (stretchUsd ?? 0) + (price(entry) ?? 0);
      continue;
    }
    if (stretchUsd === null) continue;
    if (isPromptCacheHit(entry)) {
      payback.kept += 1;
      payback.savedUsd += avoidedRewriteUsd(entry, price);
    } else {
      payback.lapsed += 1;
      payback.lapsedUsd += stretchUsd;
    }
    stretchUsd = null;
  }
  if (stretchUsd !== null) {
    const lastAt = Date.parse(requests.at(-1)?.at ?? "");
    if (input.nowMs - lastAt < input.cacheWindowMs) {
      payback.ongoing = true;
    } else {
      payback.lapsed += 1;
      payback.lapsedUsd += stretchUsd;
    }
  }
  return payback;
}

export function summarizeCost(input: {
  requests: readonly PromptCacheHistoryEntry[];
  price: RequestPricer;
  cacheWindowMs: number;
  nowMs: number;
}): SessionInsightsCost {
  let warmUpUsd = 0;
  let workUsd = 0;
  let workInputTokens = 0;
  let unpriced = 0;
  for (const entry of input.requests) {
    const usd = input.price(entry);
    if (usd === null) {
      unpriced += 1;
    } else if (entry.kind === "warm-up") {
      warmUpUsd += usd;
    } else {
      workUsd += usd;
      workInputTokens += promptCacheInputTokens(entry);
    }
  }
  return {
    warmUpUsd,
    workUsd,
    workInputTokens,
    unpriced,
    payback: summarizeWarmUpPayback(input),
  };
}
