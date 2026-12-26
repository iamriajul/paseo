import { z } from "zod";

/**
 * Session insights: what a session did over a stretch of time, summed up on the host. A long
 * session has tens of thousands of requests and tool calls, so the wire carries time slots, totals
 * and short lists, never the events themselves.
 */

/** Tool calls by what they do. `other` is every tool that is none of the first three. */
export const SessionActionKindSchema = z.enum(["commands", "edits", "reads", "other"]);
export type SessionActionKind = z.infer<typeof SessionActionKindSchema>;

/** One slot of the time axis. Slots where nothing happened are left out; absent means zero. */
export const SessionInsightsSlotSchema = z.object({
  startMs: z.number(),
  /** Context after the slot's last request of the agent's own, and its highest point. */
  contextTokens: z.number().optional(),
  peakContextTokens: z.number().optional(),
  /** Part of the slot a turn was running. */
  activeMs: z.number().optional(),
  commands: z.number().optional(),
  edits: z.number().optional(),
  reads: z.number().optional(),
  other: z.number().optional(),
  failedActions: z.number().optional(),
  /** Prompts that reached the agent: from the user, other agents, schedules. */
  messages: z.number().optional(),
  requests: z.number().optional(),
  misses: z.number().optional(),
  warmUps: z.number().optional(),
  compactions: z.number().optional(),
  /** Estimated input cost at API list prices, and the warm-up part of it. */
  costUsd: z.number().optional(),
  warmUpCostUsd: z.number().optional(),
});
export type SessionInsightsSlot = z.infer<typeof SessionInsightsSlotSchema>;

export const SessionInsightsPaybackSchema = z.object({
  kept: z.number(),
  savedUsd: z.number(),
  lapsed: z.number(),
  lapsedUsd: z.number(),
  ongoing: z.boolean(),
});

export const SessionInsightsCostSchema = z.object({
  warmUpUsd: z.number(),
  workUsd: z.number(),
  /** Input tokens of the priced requests that were not warm-ups: the input the work used. */
  workInputTokens: z.number(),
  /** Requests with no known price, left out of both sums. */
  unpriced: z.number(),
  payback: SessionInsightsPaybackSchema,
});
export type SessionInsightsCost = z.infer<typeof SessionInsightsCostSchema>;

/** Where context came from. `replies` is what no tool call or message accounts for. */
export const SessionGrowthSourceSchema = z.enum([
  "commands",
  "edits",
  "reads",
  "other",
  "messages",
  "replies",
]);
export type SessionGrowthSource = z.infer<typeof SessionGrowthSourceSchema>;

export const SessionInsightsGrowthSchema = z.object({
  /** Tokens added to the context, by source, largest first. An estimate from stored sizes. */
  sources: z.array(z.object({ source: SessionGrowthSourceSchema, tokens: z.number() })),
  /** The requests whose context grew most, largest first. */
  jumps: z.array(
    z.object({
      atMs: z.number(),
      addedTokens: z.number(),
      contextTokens: z.number(),
      source: SessionGrowthSourceSchema,
      /** The largest single tool call or message behind it, and how many others came with it. */
      label: z.string().optional(),
      others: z.number(),
    }),
  ),
});
export type SessionInsightsGrowth = z.infer<typeof SessionInsightsGrowthSchema>;

export const SessionInsightsTurnSchema = z.object({
  startMs: z.number(),
  endMs: z.number(),
  /** Start of the prompt that began the turn. */
  prompt: z.string().optional(),
  requests: z.number(),
  actions: z.number(),
  misses: z.number(),
  addedTokens: z.number(),
  contextTokens: z.number(),
  costUsd: z.number().optional(),
});
export type SessionInsightsTurn = z.infer<typeof SessionInsightsTurnSchema>;

export const SessionInsightsCompactionSchema = z.object({
  atMs: z.number(),
  trigger: z.enum(["manual", "auto"]),
  atIdleCap: z.boolean().optional(),
  beforeTokens: z.number().optional(),
  /** Context of the first request after it. */
  afterTokens: z.number().optional(),
});
export type SessionInsightsCompaction = z.infer<typeof SessionInsightsCompactionSchema>;

export const SessionIdleGapsSchema = z.object({
  key: z.enum(["under5m", "under1h", "over1h"]),
  count: z.number(),
  totalMs: z.number(),
});
export type SessionIdleGaps = z.infer<typeof SessionIdleGapsSchema>;

export const SessionCacheStrategySchema = z.object({
  key: z.enum(["5m", "5m-warm", "1h", "1h-warm"]),
  totalUsd: z.number(),
  /** Gaps this strategy came back to with a warm cache. */
  covered: z.number(),
  /** Gaps in the agent's use of its cache; requests on a model without one do not end a gap. */
  gaps: z.number(),
});
export type SessionCacheStrategy = z.infer<typeof SessionCacheStrategySchema>;

export const SessionInsightsSchema = z.object({
  /** First to last thing recorded, or to now while a turn runs. */
  session: z.object({ startMs: z.number(), endMs: z.number() }),
  range: z.object({ startMs: z.number(), endMs: z.number() }),
  slotMs: z.number(),
  slots: z.array(SessionInsightsSlotSchema),
  /** Context the range opened with: the last request before it. */
  openingContextTokens: z.number().optional(),
  /**
   * Tool calls and messages come from the stored chat, read newest first. While older ones are
   * still being read, everything from `readFromMs` on is complete; ask again for the rest.
   */
  reading: z.object({ readFromMs: z.number() }).optional(),
  /** Requests were recorded only from here on, though the session began earlier. */
  requestsFromMs: z.number().optional(),
  totals: z.object({
    activeMs: z.number(),
    actions: z.number(),
    failedActions: z.number(),
    messages: z.number(),
    /** Requests that had a cache to hit, and how many did. */
    requests: z.number(),
    hits: z.number(),
    misses: z.number(),
    warmUps: z.number(),
    compactions: z.number(),
    readTokens: z.number(),
    writeTokens: z.number(),
    /** Read tokens over all input tokens. */
    cachedShare: z.number(),
    peakContextTokens: z.number(),
  }),
  cost: SessionInsightsCostSchema,
  growth: SessionInsightsGrowthSchema,
  /** The longest, costliest and most context-hungry turns of the range, each once. */
  turns: z.array(SessionInsightsTurnSchema),
  /** Newest first. */
  compactions: z.array(SessionInsightsCompactionSchema),
  gaps: z.array(SessionIdleGapsSchema),
  strategies: z.array(SessionCacheStrategySchema),
  withoutCache: z.object({ requests: z.number(), models: z.array(z.string()) }).optional(),
  writesInferred: z.boolean().optional(),
});
export type SessionInsights = z.infer<typeof SessionInsightsSchema>;

export const SessionRequestFilterSchema = z.enum(["all", "misses", "warm-ups", "turns"]);
export type SessionRequestFilter = z.infer<typeof SessionRequestFilterSchema>;
