export const DEFAULT_CACHE_WARM_PING_PROMPT =
  "AFK for a bit, keeping you alive. Reply with 'ok' only.";

/**
 * Tool result for a question warm-up closed. It reaches the model, the transcript and the UI,
 * so it names no cache, warm-up or pings. It is written in the user's own voice: they say they
 * are away and tell the model how to ask again.
 */
export const CACHE_WARM_QUESTION_PAUSE_MESSAGE =
  "I'm AFK and couldn't answer this question. Stop here. When I'm back and write again, use my answer if it gives one. Otherwise, ask the question again with the same options.";

/**
 * Tool result for a permission request warm-up closed. Like the question message, it names no
 * cache or warm-up and speaks in the user's voice: they could not approve it, so the model stops
 * instead of trying another way, and waits for the go-ahead.
 */
export const CACHE_WARM_PERMISSION_PAUSE_MESSAGE =
  "I'm AFK and couldn't approve this. Stop here and don't try another way to do it. When I'm back I'll tell you whether to go ahead; if I don't say, ask again.";

/** A permission request warm-up closed while the user was away: what it asked to run. */
export interface PromptCacheClosedPermission {
  at: string;
  /** Tool name, e.g. Bash. */
  tool: string;
  /** The shell command, or the request's own summary for other tools. */
  command?: string;
}

/** The message "Run it now" sends: the agent asked before, so this is the go-ahead. */
export function buildClosedPermissionGoAheadPrompt(
  closed: Pick<PromptCacheClosedPermission, "tool" | "command">,
): string {
  const what = closed.command ? `${closed.tool}: ${closed.command}` : closed.tool;
  return `I'm back. Go ahead with the request I couldn't approve while I was away (${what}). Run it as you asked.`;
}

export const ONE_HOUR_CACHE_WINDOW_MS = 60 * 60 * 1000;
export const FIVE_MINUTE_CACHE_WINDOW_MS = 5 * 60 * 1000;

export const ONE_HOUR_CACHE_WARM_INTERVAL_MS = 58 * 60 * 1000;
/**
 * 4 minutes leaves a minute for the ping to reach Anthropic: it goes through Claude Code, its
 * prompt hooks and the request's start on a large context. Measured: pings fired at 270 s began
 * 289-290 s after the last request on a 500k context, and some only at 314-322 s.
 */
export const FIVE_MINUTE_CACHE_WARM_INTERVAL_MS = 4 * 60 * 1000;

export const ONE_HOUR_CACHE_WARM_MAX_PINGS = 12;
export const FIVE_MINUTE_CACHE_WARM_MAX_PINGS = 10;

export type PromptCacheTtl = "5m" | "1h";

/** Claude agent feature ids that carry the Cache window and the warm-up toggle. */
export const PROMPT_CACHE_TTL_FEATURE_ID = "prompt_cache_ttl";
export const CACHE_WARM_FEATURE_ID = "cache_warm";
/**
 * Per-agent override for compacting at the warm-up idle cap. It is stored in featureValues but not
 * listed as a provider feature: the pill owns the switch, and an unset value follows the host's
 * `cacheAutoCompact` default, which the provider cannot see.
 */
export const CACHE_AUTO_COMPACT_FEATURE_ID = "cache_auto_compact";

/**
 * Per-agent warm-up cap: how many warm-ups one idle stretch may send, from 1 up to the window's
 * own maximum. Stored daemon-side in featureValues like `cache_auto_compact`; unset uses the
 * window's maximum.
 */
export const CACHE_WARM_MAX_PINGS_FEATURE_ID = "cache_warm_max_pings";

/** Whether a value can be stored as a warm-up cap; the window's maximum clamps it at use. */
export function isCacheWarmMaxPingsValue(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= ONE_HOUR_CACHE_WARM_MAX_PINGS
  );
}

/** The window with the agent's own warm-up cap applied, never above the window's maximum. */
export function applyCacheWarmMaxPings(
  windows: PromptCacheWindows,
  explicitValue: unknown,
): PromptCacheWindows {
  if (!isCacheWarmMaxPingsValue(explicitValue)) return windows;
  return {
    ...windows,
    maxConsecutivePings: Math.min(explicitValue, windows.maxConsecutivePings),
  };
}

/**
 * Below this the context is too small for a compaction to pay: a fresh Claude Code session already
 * starts near 60k tokens, so compacting 150k saves little and loses the detail.
 */
export const CACHE_AUTO_COMPACT_MIN_CONTEXT_TOKENS = 200_000;

/**
 * Per-agent context size from which the idle cap compacts, over the host's
 * `cacheAutoCompactMinTokens`. Stored daemon-side in featureValues like `cache_auto_compact`.
 */
export const CACHE_AUTO_COMPACT_MIN_TOKENS_FEATURE_ID = "cache_auto_compact_min_tokens";
export const CACHE_AUTO_COMPACT_MIN_TOKENS_FLOOR = 50_000;
export const CACHE_AUTO_COMPACT_MIN_TOKENS_CEILING = 900_000;

export function isCacheAutoCompactMinTokensValue(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= CACHE_AUTO_COMPACT_MIN_TOKENS_FLOOR &&
    value <= CACHE_AUTO_COMPACT_MIN_TOKENS_CEILING
  );
}

/** The agent's own size, else the host's, else 200k. A value out of range counts as unset. */
export function resolveCacheAutoCompactMinTokens(input: {
  explicitValue: unknown;
  hostDefault: unknown;
}): number {
  if (isCacheAutoCompactMinTokensValue(input.explicitValue)) return input.explicitValue;
  if (isCacheAutoCompactMinTokensValue(input.hostDefault)) return input.hostDefault;
  return CACHE_AUTO_COMPACT_MIN_CONTEXT_TOKENS;
}

export const CACHE_AUTO_COMPACT_PROMPT = "/compact";

export function resolveCacheAutoCompactEnabled(input: {
  explicitValue: unknown;
  hostDefault: boolean | undefined;
}): boolean {
  return typeof input.explicitValue === "boolean"
    ? input.explicitValue
    : input.hostDefault === true;
}

/**
 * Longest foreground shell call Paseo lets a Claude agent make, per cache TTL. A main-thread
 * request can only refresh the cache once the call returns, so the 5m cap leaves the time the
 * request itself takes inside the window. It is a separate number from the 240 s warm interval.
 */
export const FOREGROUND_SHELL_CAP_MS: Record<PromptCacheTtl, number> = {
  "5m": 250_000,
  "1h": 58 * 60 * 1000,
};

export interface PromptCacheWindows {
  cacheWindowMs: number;
  warmIntervalMs: number;
  maxConsecutivePings: number;
}

const PROMPT_CACHE_WINDOWS: Record<PromptCacheTtl, PromptCacheWindows> = {
  "5m": {
    cacheWindowMs: FIVE_MINUTE_CACHE_WINDOW_MS,
    warmIntervalMs: FIVE_MINUTE_CACHE_WARM_INTERVAL_MS,
    maxConsecutivePings: FIVE_MINUTE_CACHE_WARM_MAX_PINGS,
  },
  "1h": {
    cacheWindowMs: ONE_HOUR_CACHE_WINDOW_MS,
    warmIntervalMs: ONE_HOUR_CACHE_WARM_INTERVAL_MS,
    maxConsecutivePings: ONE_HOUR_CACHE_WARM_MAX_PINGS,
  },
};

/**
 * Windows for an explicitly chosen Cache window. "Automatic" (or unset) returns null:
 * Claude Code then picks 1h or 5m from auth, overage and gateway routing, which Paseo only
 * learns from a cache write after the fact, so warm-up needs an explicit choice.
 */
export function resolvePromptCacheWindows(promptCacheTtl: unknown): PromptCacheWindows | null {
  return isPromptCacheTtl(promptCacheTtl) ? PROMPT_CACHE_WINDOWS[promptCacheTtl] : null;
}

export function isPromptCacheTtl(value: unknown): value is PromptCacheTtl {
  return value === "5m" || value === "1h";
}

export interface EffectivePromptCacheTtl {
  ttl: PromptCacheTtl;
  /**
   * observed: the latest cache write was billed at this TTL, so the running process uses it.
   * configured: nothing observed yet, the Cache window names it.
   * assumed: Automatic and nothing observed; 5m is the safe guess, because treating a 5m
   * cache as 1h lets it expire unseen, while the reverse only costs a stricter cap.
   */
  source: "observed" | "configured" | "assumed";
}

/**
 * The observed TTL comes first because a Cache window change only reaches Claude Code when its
 * process relaunches, and "Automatic" is Claude Code's choice, which Paseo only sees in writes.
 */
export function resolveEffectivePromptCacheTtl(input: {
  observedTtl: PromptCacheTtl | null | undefined;
  promptCacheTtl: unknown;
}): EffectivePromptCacheTtl {
  if (input.observedTtl) {
    return { ttl: input.observedTtl, source: "observed" };
  }
  if (isPromptCacheTtl(input.promptCacheTtl)) {
    return { ttl: input.promptCacheTtl, source: "configured" };
  }
  return { ttl: "5m", source: "assumed" };
}

/** Windows the cache really runs on, or null while Automatic and nothing has been observed. */
export function resolveEffectivePromptCacheWindows(input: {
  observedTtl: PromptCacheTtl | null | undefined;
  promptCacheTtl: unknown;
}): PromptCacheWindows | null {
  const effective = resolveEffectivePromptCacheTtl(input);
  return effective.source === "assumed" ? null : PROMPT_CACHE_WINDOWS[effective.ttl];
}

export function resolveCacheWarmEnabled(input: {
  promptCacheTtl: unknown;
  explicitValue: unknown;
}): boolean {
  if (resolvePromptCacheWindows(input.promptCacheTtl) === null) {
    return false;
  }
  if (typeof input.explicitValue === "boolean") {
    return input.explicitValue;
  }
  return input.promptCacheTtl === "5m";
}

export interface PromptCacheRequestTokens {
  readTokens: number;
  writeTokens: number;
  uncachedTokens: number;
  /** TTL the request's cache write was billed at; absent when it wrote nothing at a known TTL. */
  writeTtl?: PromptCacheTtl;
  /**
   * The provider reports cache reads only (Codex): `writeTokens` is the input the request did not
   * read, taken as written because OpenAI caches every prompt. Hits and misses follow from the
   * reads alone, so they are inferred too.
   */
  writeInferred?: boolean;
}

/** One main-thread Anthropic request, stamped when its `message_start` arrived. */
export interface PromptCacheRequestSample extends PromptCacheRequestTokens {
  at: string;
  turnId: string | null;
  isWarmPing: boolean;
  /** Model the agent ran on when the request went out; absent on samples written before it. */
  model?: string;
  /**
   * A v2 warm-up through a throwaway fork. It reads the agent's context and adds a tail of its
   * own (the ping, Claude Code's resume notices) that the agent never sends.
   */
  forkWarmUp?: boolean;
}

/**
 * turn: the first request of a turn, sent when the user or the agent itself starts one.
 * request: a later request in the same turn, sent once a tool call returns.
 * warm-up: a warm-up ping.
 */
export type PromptCacheRequestKind = "turn" | "request" | "warm-up";

/** How one main-thread request met the cache. Each request reads or writes on its own. */
export interface PromptCacheHistoryEntry {
  at: string;
  kind: PromptCacheRequestKind;
  readTokens: number;
  writeTokens: number;
  uncachedTokens: number;
  /** Time since the previous main-thread request; null for the agent's first request. */
  gapMs: number | null;
  /**
   * TTL the request's cache write was billed at, and the model it ran on, so each request can be
   * priced on its own: a session switches models (a Haiku compaction) and windows. Absent on
   * entries written before they were recorded.
   */
  writeTtl?: PromptCacheTtl;
  model?: string;
  /** See `PromptCacheRequestTokens.writeInferred`. */
  writeInferred?: boolean;
  /** On a turn: time since the latest request that was not a warm-up, so time away. */
  awayMs?: number;
  /** First request after a compaction: it has to write the new context, so it is no miss. */
  afterCompaction?: boolean;
  /**
   * The agent's own context this request is measured against: the previous request's input
   * (after a fork warm-up, the agent's last request before it, since the fork's tail is not the
   * agent's), or for a native fork's first request, the context it inherited. Absent on a fresh
   * session's first request.
   */
  previousInputTokens?: number;
  /**
   * A fork warm-up that did not read what the agent's own latest request left in the cache. It is
   * a miss whatever share it read: once such a fork has written a cache of its own, the forks after
   * it read that one, while the agent's cache expires.
   */
  warmUpMissed?: boolean;
}

/**
 * Requests kept in the snapshot history. It rides on every agent snapshot, so it stays the few
 * bars the pill draws; the whole session lives in the daemon's journal and is fetched on demand
 * with `agent.prompt_cache.history.request`.
 */
export const PROMPT_CACHE_HISTORY_LIMIT = 24;

/** Compactions kept on the snapshot, for the same reason as the history limit. */
export const PROMPT_CACHE_COMPACTION_LIMIT = 10;

/**
 * Share of its own input a request must read to count as a hit. Only records written before
 * previousInputTokens existed use it; the protocol does not judge new requests by their own input.
 */
export const PROMPT_CACHE_HIT_RATIO = 0.5;

/**
 * Share of `previousInputTokens` that a later request must read to count as a hit. The
 * cache holds what the previous request sent, so a request that reads all of it is a hit even
 * when it appends a large tool result, which is written and not read. It is 90%, not 50%,
 * because a request after an expiry can still read the shared system prefix, which is most of a
 * small context.
 */
export const PROMPT_CACHE_PREVIOUS_READ_RATIO = 0.9;

/** One context compaction, whoever asked for it. */
export interface PromptCacheCompaction {
  at: string;
  /** manual: someone sent /compact (Paseo's idle-cap compaction included); auto: Claude Code. */
  trigger: "manual" | "auto";
  /** Context size before the compaction, when Claude Code reported it. */
  preTokens?: number;
  /** Paseo compacted at the warm-up idle cap instead of letting the cache expire. */
  atIdleCap?: boolean;
}

/** Whole-session tallies; the snapshot history is only a window, these never roll off. */
export interface PromptCacheTotals {
  /**
   * Requests that had a cache to hit: not a fresh session's first request, not one after a
   * compaction.
   */
  requests: number;
  hits: number;
  /**
   * Misses a warm cache could have avoided: not a fresh session's first request, not right after
   * a compaction.
   */
  misses: number;
}

/**
 * The agent's own latest request with a prompt cache, a v1 ping included: what it read and wrote
 * is what it left in the cache, so a fork warm-up that keeps that cache reads at least as much.
 */
export interface PromptCacheOwnRequest {
  at: string;
  readTokens: number;
  writeTokens: number;
  model?: string;
}

/** The latest fork warm-up that missed the agent's cache. While it is set, warm-up uses the ping. */
export interface PromptCacheForkWarmMiss {
  at: string;
  /** What the fork wrote to a cache the agent never reads. */
  writeTokens: number;
  /** The agent process it happened under; a request from another process allows forks again. */
  runtimeId?: string;
}

/** What recording a request needs beyond the request itself. */
export interface PromptCacheRecordContext {
  /** When a fork warm-up began; its sample is stamped when it ends. */
  forkStartedAt?: string;
  /** The agent process running now. */
  runtimeId?: string;
}

export interface AgentPromptCacheState {
  lastRequest: PromptCacheRequestSample;
  /** First request of the latest turn: the one that answers "did my prompt hit the cache". */
  turnFirstRequest: PromptCacheRequestSample;
  /** TTL of the latest request that wrote to the cache; it outlives requests that only read. */
  observedTtl?: PromptCacheTtl;
  /**
   * Input of the agent's latest request of its own context, which the next request is measured
   * against. A fork warm-up leaves it: its tail never joins the agent's context, so measuring the
   * next request against the fork's input called a full read of the agent's own prefix a miss.
   * Absent on records written before it; they fall back to the latest request.
   */
  contextInputTokens?: number;
  /** Absent on records written before it and after a rewind; no fork is judged until the next one. */
  ownRequest?: PromptCacheOwnRequest;
  /** Cleared by a compaction and by the agent's first request from a new process. */
  forkWarmMiss?: PromptCacheForkWarmMiss;
  /** When warm-up closed the user's unanswered question; cleared by the user's next message. */
  questionClosedAt?: string;
  /**
   * The permission request warm-up closed while the user was away (v1 ping); cleared by the
   * user's next message.
   */
  permissionClosed?: PromptCacheClosedPermission;
  /** Latest request that was not a warm-up: where the next turn's time away starts. */
  lastActivityAt?: string;
  /**
   * Turn of the latest request on any model. `turnFirstRequest` only moves on requests with a
   * prompt cache, so a run of requests without one (`hasNoPromptCache`) tells its turns apart by
   * this. Absent on records written before it.
   */
  latestTurnId?: string | null;
  /** Oldest first, at most PROMPT_CACHE_HISTORY_LIMIT entries. */
  history?: PromptCacheHistoryEntry[];
  /** Oldest first, at most PROMPT_CACHE_COMPACTION_LIMIT entries. */
  compactions?: PromptCacheCompaction[];
  /** Absent on records written before totals existed until their next request. */
  totals?: PromptCacheTotals;
  /**
   * The session's miss total when the user cleared the red count. The count shows misses since;
   * insights keep reading the full totals and journal.
   */
  missesCleared?: PromptCacheMissesCleared;
  /**
   * Miss total the miss limit counts from. An agent recorded before the limit existed starts at
   * the misses it already had, so updating the host blocks nobody for its past, and misses older
   * daemons counted for requests with no prompt cache never add up to a block.
   */
  missLimitBase?: number;
  /** The miss limit stopped this agent. Only the user's Clear removes it. */
  missBlock?: PromptCacheMissBlock;
}

/** The agent went over the host's cache miss limit, so nothing may start a request for it. */
export interface PromptCacheMissBlock {
  at: string;
  /** Misses counted toward the limit when it was passed. */
  misses: number;
  limit: number;
  /** Paseo compacted the agent after stopping it; absent while it runs and when it failed. */
  compacted?: boolean;
}

export const DEFAULT_CACHE_MISS_LIMIT = 10;
export const CACHE_MISS_LIMIT_MAX = 1_000;

/** Host settings `cacheMissLimitEnabled` and `cacheMissLimit`; null when the limit is off. */
export function resolveCacheMissLimit(input: { enabled: unknown; limit: unknown }): number | null {
  if (input.enabled === false) return null;
  return typeof input.limit === "number" &&
    Number.isInteger(input.limit) &&
    input.limit >= 1 &&
    input.limit <= CACHE_MISS_LIMIT_MAX
    ? input.limit
    : DEFAULT_CACHE_MISS_LIMIT;
}

/** Misses that count toward the limit: since the user's Clear and since the limit existed. */
export function promptCacheMissesTowardLimit(
  state: Pick<AgentPromptCacheState, "totals" | "missesCleared" | "missLimitBase">,
): number {
  if (!state.totals) return 0;
  const base = Math.max(state.missesCleared?.misses ?? 0, state.missLimitBase ?? 0);
  return Math.max(0, state.totals.misses - base);
}

export interface PromptCacheMissesCleared {
  at: string;
  misses: number;
}

/** Misses since the user last cleared the count: the red number in the pill and sidebar. */
export function visiblePromptCacheMisses(
  totals: Pick<PromptCacheTotals, "misses">,
  cleared: PromptCacheMissesCleared | undefined,
): number {
  return Math.max(0, totals.misses - (cleared?.misses ?? 0));
}

/**
 * A hit reads the context the previous request left in the cache. A fresh session's first request
 * has no earlier request to read, so it never hits, even when the API reports a shared-prefix
 * read. A native fork's first request is measured against the context it inherited.
 */
export function isPromptCacheHit(
  entry: PromptCacheRequestTokens &
    Pick<PromptCacheHistoryEntry, "gapMs" | "previousInputTokens" | "warmUpMissed">,
): boolean {
  if (entry.gapMs === null || entry.warmUpMissed || hasNoPromptCache(entry)) return false;
  if (entry.previousInputTokens !== undefined) {
    return entry.readTokens >= PROMPT_CACHE_PREVIOUS_READ_RATIO * entry.previousInputTokens;
  }
  return (promptCacheHitRatio(entry) ?? 0) >= PROMPT_CACHE_HIT_RATIO;
}

/**
 * A request that neither read nor wrote the cache had no prompt cache at all: Claude Code sent it
 * to a model without one (GPT or Gemini through CLIProxyAPI, which reports no cache fields), or it
 * was under the cacheable minimum. On this host every GPT and Gemini request journalled read and
 * wrote 0, and every Claude request did one or the other, so the tokens decide, not the model id:
 * entries written before `model` existed are judged the same way, and a gateway's Claude id that
 * `isClaudeModel` rejects (`-dd-`) still counts.
 */
export function hasNoPromptCache(
  tokens: Pick<PromptCacheRequestTokens, "readTokens" | "writeTokens">,
): boolean {
  return tokens.readTokens === 0 && tokens.writeTokens === 0;
}

/**
 * A request that is neither a hit nor a miss, so the counts and charts leave it out entirely:
 * the first request after a compaction, whose compacted context was never cached (the compaction
 * itself shows), and a request with no prompt cache (`hasNoPromptCache`), which the request list
 * still shows with its model.
 */
export function isUncountedPromptCacheRequest(
  entry: Pick<PromptCacheHistoryEntry, "afterCompaction" | "readTokens" | "writeTokens">,
): boolean {
  return entry.afterCompaction === true || hasNoPromptCache(entry);
}

/**
 * A miss worth a red number: the request came after cached context and did not read it. A fresh
 * session's first request has no context before it, and the first request after a compaction
 * writes context that was never cached, so neither is a miss.
 */
export function isAvoidablePromptCacheMiss(entry: PromptCacheHistoryEntry): boolean {
  return entry.gapMs !== null && !isUncountedPromptCacheRequest(entry) && !isPromptCacheHit(entry);
}

/**
 * The CLIProxyAPI account that started serving an agent's session. The first record names the
 * account the session began on; each later one is a switch, with the account it left and why.
 */
export interface GatewayAccountChange {
  /** When the account served its first request for the session, by the Gateway's clock. */
  at: string;
  /** Masked account label, as `/v1/quota` shows it. */
  account: string;
  plan?: string;
  /** The account the session left; absent on the session's first account. */
  from?: string;
  /** "quota" | "cooldown" | "error" | "rebind", or a newer value the Gateway added. */
  reason?: string;
  statusCode?: number;
  /** `at` of the request that missed the cache because of this switch, when one did. */
  missAt?: string;
}

/**
 * Why Paseo's warm-up let a still-warm cache expire. Account reasons come from the check that
 * runs before every warm-up:
 * - "quota": a quota window of the serving account is used up.
 * - "cooldown": the serving account is cooling down, unavailable or disabled for the model.
 * - "unlisted": the quota list for the model no longer shows the serving account.
 * - "moved": the Gateway had already moved the session to another account (`account`).
 * - "untracked": the Gateway no longer tracks the session.
 * - "unsupported": the Gateway cannot say which account serves the session.
 * - "unconfirmed": the Gateway did not answer the check before the cache expired.
 * The others come from the warm-up's own limits:
 * - "capped": the idle cap was reached without a compaction.
 * - "failed": the last warm-up did not reach Anthropic.
 * - "parent-answers": a child's question waits on its parent agent.
 * - "off": warm-up was off, or the Cache window is Automatic, which cannot be warmed.
 * The rest are noted when the cache runs out and nothing above explained it:
 * - "busy": the agent was mid-turn or waiting, and a v1 ping needs it idle.
 * - "closed": the agent's process was closed.
 * - "compacted": warm-up was paused after a compaction.
 * - "miss-limit": the cache miss limit had stopped the agent.
 * - "restart": the daemon restarted or was down while the cache ran out.
 * - "late": the warm-up was due but did not start in time, as on a suspended or overloaded host.
 * A later daemon may add values; show those generically.
 */
export type CacheWarmStopReason =
  | "quota"
  | "cooldown"
  | "unlisted"
  | "moved"
  | "untracked"
  | "unsupported"
  | "unconfirmed"
  | "capped"
  | "failed"
  | "parent-answers"
  | "off"
  | "busy"
  | "closed"
  | "compacted"
  | "miss-limit"
  | "restart"
  | "late";

/** One idle stretch whose warm-up stopped and left the cache to expire, and why. */
export interface CacheWarmStop {
  at: string;
  /** A CacheWarmStopReason, or a newer value a later daemon adds. */
  reason: string;
  /** Masked account label: the blocked serving account, or the one the session moved to. */
  account?: string;
  /** When the account can serve again, when the Gateway says. */
  until?: string;
  /** The used-up quota window's name, for "quota". */
  window?: string;
}

/** Account changes kept on the agent snapshot; the journal keeps them all for insights. */
export const GATEWAY_ACCOUNT_CHANGE_LIMIT = 12;

/**
 * How far the Gateway's request start may sit after the daemon's record of the same request.
 * The daemon records a request when its first response event arrives, so it normally reads
 * later than the Gateway; the slack covers clock drift between the two hosts.
 */
export const GATEWAY_SWITCH_MATCH_SLACK_MS = 2_000;

/**
 * The request a switch cost the cache: the first one recorded at or after the switch, when it
 * missed inside the cache window. The new account holds none of the old one's cache, so that
 * request writes the whole context again. A miss after the window is the expiry's, whichever
 * account answered, the same precedence the cache insights give it. Returns the request's `at`,
 * or undefined when it read the cache, came after the window, or none was recorded yet.
 */
export function findGatewaySwitchMiss(
  requests: readonly PromptCacheHistoryEntry[],
  switchAt: string,
  cacheWindowMs: number,
): string | undefined {
  const switchMs = Date.parse(switchAt);
  if (!Number.isFinite(switchMs)) return undefined;
  const first = requests.find(
    (entry) => Date.parse(entry.at) >= switchMs - GATEWAY_SWITCH_MATCH_SLACK_MS,
  );
  if (!first || !isAvoidablePromptCacheMiss(first)) return undefined;
  return first.gapMs !== null && first.gapMs > cacheWindowMs ? undefined : first.at;
}

function addToTotals(totals: PromptCacheTotals, entry: PromptCacheHistoryEntry): PromptCacheTotals {
  // Neither the agent's first request nor the first after a compaction had a cache to hit.
  if (isUncountedPromptCacheRequest(entry) || entry.gapMs === null) return totals;
  return {
    requests: totals.requests + 1,
    hits: totals.hits + (isPromptCacheHit(entry) ? 1 : 0),
    misses: totals.misses + (isAvoidablePromptCacheMiss(entry) ? 1 : 0),
  };
}

const EMPTY_TOTALS: PromptCacheTotals = { requests: 0, hits: 0, misses: 0 };

/** Tallies a run of entries; also seeds totals for records written before they existed. */
export function sumPromptCacheTotals(
  entries: readonly PromptCacheHistoryEntry[],
): PromptCacheTotals {
  return entries.reduce(addToTotals, EMPTY_TOTALS);
}

/** Input tokens of one request: the context the model read, so the session's size at that point. */
export function promptCacheInputTokens(tokens: PromptCacheRequestTokens): number {
  return tokens.readTokens + tokens.writeTokens + tokens.uncachedTokens;
}

function elapsedSinceMs(fromIso: string | undefined, toIso: string): number | null {
  const fromMs = fromIso ? new Date(fromIso).getTime() : Number.NaN;
  return Number.isFinite(fromMs) ? Math.max(0, new Date(toIso).getTime() - fromMs) : null;
}

function resolveRequestKind(sample: PromptCacheRequestSample, startsTurn: boolean) {
  if (sample.isWarmPing) return "warm-up";
  return startsTurn ? "turn" : "request";
}

/** A compaction landed since the previous request, so this one writes the compacted context. */
function followsCompaction(previous: AgentPromptCacheState | undefined): boolean {
  const lastCompactionAt = previous?.compactions?.at(-1)?.at;
  return lastCompactionAt !== undefined && lastCompactionAt >= (previous?.lastRequest.at ?? "");
}

/**
 * The context a native fork inherits from its parent: the parent's last request before the fork.
 * The fork reads that context from the cache, so its first request is measured against it.
 */
export interface PromptCacheInheritance {
  at: string;
  inputTokens: number;
}

/** The agent's own context as of its latest request; a fork warm-up's tail is not part of it. */
function agentContextInputTokens(state: AgentPromptCacheState): number {
  return state.contextInputTokens ?? promptCacheInputTokens(state.lastRequest);
}

/** A fork warm-up leaves the agent's context as it was; any other request is the new context. */
function nextContextInputTokens(
  previous: AgentPromptCacheState | undefined,
  sample: PromptCacheRequestSample,
): number {
  return sample.forkWarmUp && previous
    ? agentContextInputTokens(previous)
    : promptCacheInputTokens(sample);
}

/**
 * The state as of the agent's latest request that had a prompt cache. A state holding only
 * requests without one (the session began on GPT) has no cache to measure against.
 */
function cachedBasis(
  previous: AgentPromptCacheState | undefined,
): AgentPromptCacheState | undefined {
  return previous && !hasNoPromptCache(previous.lastRequest) ? previous : undefined;
}

function startsNewTurn(
  previous: AgentPromptCacheState | undefined,
  sample: PromptCacheRequestSample,
): boolean {
  if (!previous) return true;
  const latestTurnId =
    previous.latestTurnId === undefined ? previous.turnFirstRequest.turnId : previous.latestTurnId;
  return !sample.isWarmPing && latestTurnId !== sample.turnId;
}

interface MeasureBasis {
  /** When the context this request is measured against was last sent; the gap runs from it. */
  basisAt: string | undefined;
  /** That context's size; 0 when there is none to measure against. */
  previousInputTokens: number;
}

/**
 * What a request is measured against. One without a prompt cache is measured against nothing (it
 * can neither hit nor miss); its gap runs from the latest request on any model. Any other is
 * measured against the agent's context as of its previous request that had a cache, since requests
 * without one never touch it, else, for a native fork's first request, what it inherited.
 */
function resolveMeasureBasis(
  previous: AgentPromptCacheState | undefined,
  sample: PromptCacheRequestSample,
  inherited: PromptCacheInheritance | undefined,
): MeasureBasis {
  if (hasNoPromptCache(sample)) {
    return {
      basisAt: previous?.history?.at(-1)?.at ?? previous?.lastRequest.at,
      previousInputTokens: 0,
    };
  }
  const basis = cachedBasis(previous);
  if (basis) {
    return { basisAt: basis.lastRequest.at, previousInputTokens: agentContextInputTokens(basis) };
  }
  // Only requests without a cache so far: Claude's first write is a fresh session's.
  if (previous) return { basisAt: undefined, previousInputTokens: 0 };
  return { basisAt: inherited?.at, previousInputTokens: inherited?.inputTokens ?? 0 };
}

function buildHistoryEntry(
  previous: AgentPromptCacheState | undefined,
  sample: PromptCacheRequestSample,
  startsTurn: boolean,
  inherited: PromptCacheInheritance | undefined,
): PromptCacheHistoryEntry {
  const kind: PromptCacheRequestKind = resolveRequestKind(sample, startsTurn);
  const { basisAt, previousInputTokens } = resolveMeasureBasis(previous, sample, inherited);
  const basisActivityAt = previous?.lastActivityAt ?? inherited?.at;
  const awayMs = kind === "turn" ? elapsedSinceMs(basisActivityAt, sample.at) : null;
  const afterCompaction = followsCompaction(previous);
  return {
    at: sample.at,
    kind,
    readTokens: sample.readTokens,
    writeTokens: sample.writeTokens,
    uncachedTokens: sample.uncachedTokens,
    gapMs: elapsedSinceMs(basisAt, sample.at),
    ...(sample.writeTtl ? { writeTtl: sample.writeTtl } : {}),
    ...(sample.model ? { model: sample.model } : {}),
    ...(sample.writeInferred ? { writeInferred: true } : {}),
    ...(awayMs === null ? {} : { awayMs }),
    ...(afterCompaction ? { afterCompaction: true } : {}),
    ...(previousInputTokens > 0 ? { previousInputTokens } : {}),
  };
}

/** A warm-up belongs to no turn, so it leaves the latest turn as it was. */
function nextLatestTurnId(
  previous: AgentPromptCacheState | undefined,
  sample: PromptCacheRequestSample,
): string | null | undefined {
  return sample.isWarmPing ? previous?.latestTurnId : sample.turnId;
}

function appendHistory(
  previous: AgentPromptCacheState | undefined,
  entry: PromptCacheHistoryEntry,
): PromptCacheHistoryEntry[] {
  return [...(previous?.history ?? []), entry].slice(-PROMPT_CACHE_HISTORY_LIMIT);
}

/**
 * A request without a prompt cache, or a fork warm-up that missed, leaves the agent's cache as it
 * was: the countdown, the TTL, the context the next request is measured against and the last
 * prompt's hit all stay on the latest request that touched it. It is still part of the history.
 */
function keepCacheState(
  previous: AgentPromptCacheState,
  sample: PromptCacheRequestSample,
  next: Pick<AgentPromptCacheState, "latestTurnId" | "history" | "totals" | "missLimitBase">,
): AgentPromptCacheState {
  return {
    ...previous,
    ...next,
    lastActivityAt: sample.isWarmPing ? previous.lastActivityAt : sample.at,
  };
}

/** A request keeps the miss limit's block, and starts the count of an agent older than the limit. */
function nextMissLimitState(
  previous: AgentPromptCacheState | undefined,
  priorTotals: PromptCacheTotals,
): Pick<AgentPromptCacheState, "missLimitBase" | "missBlock"> {
  if (!previous) return { missLimitBase: 0 };
  return {
    missLimitBase: previous.missLimitBase ?? priorTotals.misses,
    ...(previous.missBlock ? { missBlock: previous.missBlock } : {}),
  };
}

/** A fork this close to a request of the agent's own ran beside it, so it could not read its write. */
export const FORK_WARM_OVERLAP_MS = 30_000;

/**
 * How far short of the agent's cache a fork may read and still have kept it. Over two months of
 * journals two forks fell 2 and 84 tokens short and did no harm; every real miss, the forks reading
 * a cache an earlier miss wrote included, fell at least 800 short.
 */
export const FORK_WARM_MISS_SLACK_TOKENS = 256;

function toOwnRequest(sample: PromptCacheRequestSample): PromptCacheOwnRequest {
  return {
    at: sample.at,
    readTokens: sample.readTokens,
    writeTokens: sample.writeTokens,
    ...(sample.model ? { model: sample.model } : {}),
  };
}

/** The agent's cache may have expired before the fork ended, by the TTL last seen, else 5 minutes. */
function endedAfterExpiry(
  previous: AgentPromptCacheState,
  sample: PromptCacheRequestSample,
): boolean {
  const anchorMs = resolvePromptCacheAnchorMs({ promptCache: previous });
  if (anchorMs === null) return false;
  const { cacheWindowMs } = PROMPT_CACHE_WINDOWS[previous.observedTtl ?? "5m"];
  return Date.parse(sample.at) >= anchorMs + cacheWindowMs;
}

/**
 * Whether a fork warm-up failed to keep the agent's cache: it read less than the agent's own latest
 * request left there. A fork that came too late to read it renewed it by writing the context again,
 * so there its write counts too; one that sent less than the agent's context is still a miss.
 * False whenever it cannot be told: no such request is on record, the two overlapped, the context
 * was compacted since, the model changed, or the fork had no prompt cache.
 */
function missedAgentCache(
  previous: AgentPromptCacheState | undefined,
  sample: PromptCacheRequestSample,
  context: PromptCacheRecordContext,
): boolean {
  const own = previous?.ownRequest;
  if (!previous || !sample.forkWarmUp || !own || hasNoPromptCache(sample)) return false;
  if (sample.model !== own.model) return false;
  if (context.forkStartedAt !== undefined && own.at >= context.forkStartedAt) return false;
  if (Date.parse(sample.at) - Date.parse(own.at) < FORK_WARM_OVERLAP_MS) return false;
  if ((previous.compactions?.at(-1)?.at ?? "") >= own.at) return false;
  const keptTokens =
    sample.readTokens + (endedAfterExpiry(previous, sample) ? sample.writeTokens : 0);
  return keptTokens + FORK_WARM_MISS_SLACK_TOKENS < own.readTokens + own.writeTokens;
}

/** Counts the miss and leaves everything known about the agent's own cache as it was. */
function recordMissedForkWarmUp(
  previous: AgentPromptCacheState,
  sample: PromptCacheRequestSample,
  context: PromptCacheRecordContext,
): AgentPromptCacheState {
  const entry = { ...buildHistoryEntry(previous, sample, false, undefined), warmUpMissed: true };
  const priorTotals = previous.totals ?? sumPromptCacheTotals(previous.history ?? []);
  return {
    ...keepCacheState(previous, sample, {
      latestTurnId: previous.latestTurnId,
      history: appendHistory(previous, entry),
      totals: addToTotals(priorTotals, entry),
      ...nextMissLimitState(previous, priorTotals),
    }),
    forkWarmMiss: {
      at: sample.at,
      writeTokens: sample.writeTokens,
      ...(context.runtimeId ? { runtimeId: context.runtimeId } : {}),
    },
  };
}

/** Forks stay off for the process one missed under; a request from another process allows them. */
function nextForkWarmState(
  previous: AgentPromptCacheState | undefined,
  sample: PromptCacheRequestSample,
  context: PromptCacheRecordContext,
): Pick<AgentPromptCacheState, "ownRequest" | "forkWarmMiss"> {
  const miss = previous?.forkWarmMiss;
  const keepsMiss = miss && (sample.forkWarmUp || miss.runtimeId === context.runtimeId);
  const ownRequest = sample.forkWarmUp ? previous?.ownRequest : toOwnRequest(sample);
  return {
    ...(ownRequest ? { ownRequest } : {}),
    ...(keepsMiss ? { forkWarmMiss: miss } : {}),
  };
}

/** Records one main-thread request into the cache state; pure so the daemon and tests share it. */
export function recordPromptCacheRequest(
  previous: AgentPromptCacheState | undefined,
  sample: PromptCacheRequestSample,
  inherited?: PromptCacheInheritance,
  context: PromptCacheRecordContext = {},
): AgentPromptCacheState {
  if (previous && missedAgentCache(previous, sample, context)) {
    return recordMissedForkWarmUp(previous, sample, context);
  }
  // A warm-up belongs to no turn: it can land in the middle of one, and the agent's next request
  // there still continues that turn.
  const startsTurn = startsNewTurn(previous, sample);
  const entry = buildHistoryEntry(previous, sample, startsTurn, inherited);
  const priorTotals = previous?.totals ?? sumPromptCacheTotals(previous?.history ?? []);
  const latestTurnId = nextLatestTurnId(previous, sample);
  const history = appendHistory(previous, entry);
  const limitState = nextMissLimitState(previous, priorTotals);
  const basis = hasNoPromptCache(sample) ? cachedBasis(previous) : undefined;
  if (basis) {
    return keepCacheState(basis, sample, {
      latestTurnId,
      history,
      totals: priorTotals,
      ...limitState,
    });
  }
  return {
    lastRequest: sample,
    turnFirstRequest: previous && !startsTurn ? previous.turnFirstRequest : sample,
    observedTtl: sample.writeTtl ?? previous?.observedTtl,
    contextInputTokens: nextContextInputTokens(previous, sample),
    ...nextForkWarmState(previous, sample, context),
    questionClosedAt: previous?.questionClosedAt,
    permissionClosed: previous?.permissionClosed,
    lastActivityAt: sample.isWarmPing ? previous?.lastActivityAt : sample.at,
    latestTurnId,
    history,
    compactions: previous?.compactions,
    totals: addToTotals(priorTotals, entry),
    missesCleared: previous?.missesCleared,
    ...limitState,
  };
}

/** Last entry recordPromptCacheRequest appended; the daemon journals it. */
export function latestPromptCacheEntry(
  state: AgentPromptCacheState,
): PromptCacheHistoryEntry | undefined {
  return state.history?.at(-1);
}

/**
 * A rewind cut the context, so the next fork reads less than the agent's last request left in the
 * cache and that says nothing about whether it kept it.
 */
export function recordPromptCacheRewind(state: AgentPromptCacheState): AgentPromptCacheState {
  const { ownRequest: _ownRequest, ...rest } = state;
  return rest;
}

/**
 * Records a compaction. Without a request on record there is no cache state to attach it to,
 * and the next request is the agent's first anyway, so nothing is lost.
 */
export function recordPromptCacheCompaction(
  previous: AgentPromptCacheState | undefined,
  compaction: PromptCacheCompaction,
): AgentPromptCacheState | undefined {
  if (!previous) return undefined;
  // Claude Code renders the prompt again after a compaction, so a fork may match it again.
  const { forkWarmMiss: _forkWarmMiss, ...rest } = previous;
  return {
    ...rest,
    compactions: [...(previous.compactions ?? []), compaction].slice(
      -PROMPT_CACHE_COMPACTION_LIMIT,
    ),
  };
}

/**
 * The agent's latest activity was a compaction, the user's own `/compact` or the idle cap's: no
 * request of the agent's own came after it. The next message writes only the compacted summary, and
 * no request has written that summary to the cache yet, so warm-up stays paused until then: a ping
 * would pay for the first write itself. A warm-up does not move `lastActivityAt`.
 * A compaction is recorded after its own request starts, so a user's `/compact` turn counts too.
 */
export function lastTurnWasCompaction(
  promptCache: Pick<AgentPromptCacheState, "compactions" | "lastActivityAt"> | null | undefined,
): boolean {
  const last = promptCache?.compactions?.at(-1);
  if (!last) return false;
  return (promptCache?.lastActivityAt ?? "") <= last.at;
}

/**
 * Anthropic restarts the cache TTL when a request is processed, not when the turn ends.
 * A turn makes many requests, so the latest request start is the anchor; turn end is
 * only the fallback for records written before request samples existed.
 */
export function resolvePromptCacheAnchorMs(input: {
  promptCache?: {
    lastRequest: { at: string } & Partial<
      Pick<PromptCacheRequestTokens, "readTokens" | "writeTokens">
    >;
  } | null;
  lastResponseAt?: Date | string | null;
}): number | null {
  const lastRequest = input.promptCache?.lastRequest;
  // Only requests without a prompt cache so far (a session begun on GPT): nothing to keep warm.
  if (
    lastRequest &&
    lastRequest.readTokens !== undefined &&
    lastRequest.writeTokens !== undefined &&
    hasNoPromptCache({ readTokens: lastRequest.readTokens, writeTokens: lastRequest.writeTokens })
  ) {
    return null;
  }
  const requestAt = lastRequest?.at;
  const source = requestAt ?? input.lastResponseAt ?? null;
  if (source === null) {
    return null;
  }
  const ms = new Date(source).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function promptCacheHitRatio(sample: PromptCacheRequestTokens): number | null {
  const total = sample.readTokens + sample.writeTokens + sample.uncachedTokens;
  return total > 0 ? sample.readTokens / total : null;
}

export function isCacheWarmPrompt(text: string | null | undefined): boolean {
  if (!text) return false;
  return text.trim() === DEFAULT_CACHE_WARM_PING_PROMPT;
}

export function isCacheWarmReply(text: string | null | undefined): boolean {
  if (!text) return false;
  const normalized = text.trim().toLowerCase();
  return normalized === "ok" || normalized === "ok." || normalized === "ok!";
}

export const CLAUDE_FAMILY_ALIASES = new Set(["opus", "sonnet", "haiku", "fable"]);

export function isClaudeModel(modelId: string | null | undefined): boolean {
  if (!modelId) return true;
  const trimmed = modelId.trim().toLowerCase();
  if (trimmed.includes("-dd-")) {
    return false;
  }
  const bareModel = trimmed.split("/").pop() ?? "";
  if (CLAUDE_FAMILY_ALIASES.has(bareModel)) {
    return true;
  }
  const stripped = bareModel.replace(/^(?:us|eu|asia|ap)\.anthropic\./, "");
  return stripped.startsWith("claude");
}

export function isQuestionPermission(permission: {
  kind?: string | null;
  name?: string | null;
}): boolean {
  return permission.kind === "question" || permission.name === "AskUserQuestion";
}

/**
 * Host setting `cacheExpiryStop`: what the daemon does once a Claude agent's cache expires.
 * Claude's own cron and wake-up timers and its task notifications run inside the Claude process,
 * so stopping the process is the only way to keep them from waking the agent cold.
 * when-idle: stop the process unless a background task is still running.
 * always: stop it, background tasks included.
 * off: leave it running.
 */
export const CACHE_EXPIRY_STOP_POLICIES = ["when-idle", "always", "off"] as const;
export type CacheExpiryStopPolicy = (typeof CACHE_EXPIRY_STOP_POLICIES)[number];
export const DEFAULT_CACHE_EXPIRY_STOP_POLICY: CacheExpiryStopPolicy = "when-idle";

export function resolveCacheExpiryStopPolicy(value: unknown): CacheExpiryStopPolicy {
  return (CACHE_EXPIRY_STOP_POLICIES as readonly unknown[]).includes(value)
    ? (value as CacheExpiryStopPolicy)
    : DEFAULT_CACHE_EXPIRY_STOP_POLICY;
}

/**
 * Host setting `cacheWarmMode`: how warm-up reaches the cache.
 * ping (v1, default): a short turn sent to the agent, so it needs an idle agent and leaves the ping
 * and its reply in the transcript.
 * fork (v2, experimental): a throwaway fork of the session sends one request, so running and
 * blocked agents warm too and nothing reaches the transcript. The fork sends the session's own ID
 * in X-Claude-Code-Session-Id, so a gateway that keeps sessions sticky to accounts routes it to
 * the account that holds the session's cache.
 */
export const CACHE_WARM_MODES = ["ping", "fork"] as const;
export type CacheWarmMode = (typeof CACHE_WARM_MODES)[number];
export const DEFAULT_CACHE_WARM_MODE: CacheWarmMode = "ping";

export function resolveCacheWarmMode(value: unknown): CacheWarmMode {
  return (CACHE_WARM_MODES as readonly unknown[]).includes(value)
    ? (value as CacheWarmMode)
    : DEFAULT_CACHE_WARM_MODE;
}

/**
 * Host setting `childReportExpiredCache`: what a child agent's report does to an orchestrator whose
 * cache has expired. A report is a prompt, so delivering it to a cold orchestrator writes its whole
 * context again at full price.
 * wake: deliver it now; the orchestrator wakes and writes its context again.
 * hold: keep it and deliver it into the orchestrator's next turn; the report itself never wakes it.
 * keep-warm: keep warming the orchestrator past the idle cap while a child it waits on can still
 * report, so the report lands in a warm cache. One long child keeps a large context warm all night.
 */
export const CHILD_REPORT_EXPIRED_CACHE_POLICIES = ["wake", "hold", "keep-warm"] as const;
export type ChildReportExpiredCachePolicy = (typeof CHILD_REPORT_EXPIRED_CACHE_POLICIES)[number];
export const DEFAULT_CHILD_REPORT_EXPIRED_CACHE_POLICY: ChildReportExpiredCachePolicy = "wake";

export function resolveChildReportExpiredCachePolicy(
  value: unknown,
): ChildReportExpiredCachePolicy {
  return (CHILD_REPORT_EXPIRED_CACHE_POLICIES as readonly unknown[]).includes(value)
    ? (value as ChildReportExpiredCachePolicy)
    : DEFAULT_CHILD_REPORT_EXPIRED_CACHE_POLICY;
}

/**
 * When a Claude agent's cache expires, or null when that is not known: another provider or model,
 * the Automatic Cache window (Claude Code picks the TTL), or no request yet.
 */
export function resolvePromptCacheExpiresAtMs(input: {
  provider: string;
  modelId: string | null | undefined;
  promptCacheTtl: unknown;
  observedTtl: PromptCacheTtl | null | undefined;
  anchorMs: number | null;
}): number | null {
  if (input.provider !== "claude" || !isClaudeModel(input.modelId)) return null;
  if (input.anchorMs === null || resolvePromptCacheWindows(input.promptCacheTtl) === null) {
    return null;
  }
  const windows = resolveEffectivePromptCacheWindows({
    observedTtl: input.observedTtl,
    promptCacheTtl: input.promptCacheTtl,
  });
  return windows ? input.anchorMs + windows.cacheWindowMs : null;
}
