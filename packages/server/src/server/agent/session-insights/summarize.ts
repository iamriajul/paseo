import {
  FIVE_MINUTE_CACHE_WINDOW_MS,
  hasNoPromptCache,
  isAvoidablePromptCacheMiss,
  isPromptCacheHit,
  isUncountedPromptCacheRequest,
  promptCacheInputTokens,
  type PromptCacheCompaction,
  type PromptCacheHistoryEntry,
} from "@getpaseo/protocol/agent-cache-warm";
import { createRequestPricer, type RequestPricer } from "@getpaseo/protocol/claude-pricing";
import type {
  SessionGrowthSource,
  SessionInsights,
  SessionInsightsCompaction,
  SessionInsightsGrowth,
  SessionInsightsSlot,
  SessionInsightsTurn,
} from "@getpaseo/protocol/session-insights";
import {
  compareCacheStrategies,
  countGaps,
  splitSessionActivity,
  type TimeSpan,
} from "./activity.js";
import type { ChatEvent } from "./chat-index.js";
import { summarizeCost } from "./cost.js";
import { gridFor } from "./slots.js";

/** Stored tool output runs at about this many characters a token; growth figures are estimates. */
const CHARS_PER_TOKEN = 3.5;
const JUMP_LIMIT = 6;
/** A smaller step is an ordinary tool call, not something to look into. */
const JUMP_MIN_TOKENS = 1_000;
const TURNS_PER_RANKING = 5;
const COMPACTION_LIMIT = 20;
/** The first request follows the first prompt within this; a longer lead means a late journal. */
const JOURNAL_START_SLACK_MS = 10 * 60_000;

export interface SessionRecord {
  requests: readonly PromptCacheHistoryEntry[];
  compactions: readonly PromptCacheCompaction[];
  /** By time. */
  events: readonly ChatEvent[];
  /** When the stored chat began, known before its events are read. */
  chatStartMs: number | null;
  /** Events before this are still being read; null when all are here. */
  readFromMs: number | null;
}

export interface SummaryScope {
  fromMs?: number;
  toMs?: number;
  lastMs?: number;
  cacheWindowMs: number;
  model?: string;
}

export interface SummaryInput extends SummaryScope {
  record: SessionRecord;
  maxSlots: number;
  utcOffsetMinutes?: number;
  busy: boolean;
  nowMs: number;
  /** Names a tool call or a message. Read on demand: only the few listed ones need a name. */
  label: (event: ChatEvent) => string | undefined;
}

interface OwnRequest {
  entry: PromptCacheHistoryEntry;
  atMs: number;
  /** Context size; 0 when it is unknown. */
  inputTokens: number;
  /** Context added since the previous request; zero after a compaction and on the first. */
  addedTokens: number;
  previousAtMs: number;
}

type InRange = (ms: number) => boolean;

/** Index of the first event after `ms`. */
function firstAfter(events: readonly ChatEvent[], ms: number): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (events[middle]!.atMs <= ms) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Events in `(afterMs, untilMs]`: what happened between two requests. */
function eventsBetween(
  events: readonly ChatEvent[],
  afterMs: number,
  untilMs: number,
): readonly ChatEvent[] {
  return events.slice(firstAfter(events, afterMs), firstAfter(events, untilMs));
}

/**
 * Each provider counts the same context in its own tokens, so a switch between them is no growth.
 * An agent's models with a prompt cache are its own provider's; any two others may differ.
 */
function countsTokensAlike(a: PromptCacheHistoryEntry, b: PromptCacheHistoryEntry): boolean {
  if (hasNoPromptCache(a) !== hasNoPromptCache(b)) return false;
  return !hasNoPromptCache(a) || a.model === b.model;
}

function toOwnRequests(requests: readonly PromptCacheHistoryEntry[]): OwnRequest[] {
  const own: OwnRequest[] = [];
  for (const entry of requests) {
    // A warm-up fork's input is not the agent's context: it adds a tail the agent never sends.
    if (entry.kind === "warm-up") continue;
    const previous = own.at(-1);
    // A provider can answer without usage; the context is then what it was, unless compacted since.
    const carriedTokens = entry.afterCompaction ? 0 : (previous?.inputTokens ?? 0);
    const inputTokens = promptCacheInputTokens(entry) || carriedTokens;
    const comparable =
      previous !== undefined &&
      previous.inputTokens > 0 &&
      !entry.afterCompaction &&
      countsTokensAlike(entry, previous.entry);
    own.push({
      entry,
      atMs: Date.parse(entry.at),
      inputTokens,
      addedTokens: comparable ? Math.max(0, inputTokens - previous.inputTokens) : 0,
      previousAtMs: previous?.atMs ?? Number.NEGATIVE_INFINITY,
    });
  }
  return own;
}

/** The journal's compactions, and from before it began, the ones the chat shows. */
function mergeCompactions(
  record: SessionRecord,
  own: readonly OwnRequest[],
): SessionInsightsCompaction[] {
  const journaled = record.compactions.map((compaction) => ({
    atMs: Date.parse(compaction.at),
    trigger: compaction.trigger,
    ...(compaction.atIdleCap ? { atIdleCap: true } : {}),
    ...(compaction.preTokens === undefined ? {} : { beforeTokens: compaction.preTokens }),
  }));
  const journalStartMs = Math.min(
    own[0]?.atMs ?? Number.POSITIVE_INFINITY,
    journaled[0]?.atMs ?? Number.POSITIVE_INFINITY,
  );
  const earlier = record.events.flatMap((event) =>
    event.kind === "compaction" && event.atMs < journalStartMs
      ? [
          {
            atMs: event.atMs,
            trigger: event.trigger ?? ("auto" as const),
            ...(event.preTokens === undefined ? {} : { beforeTokens: event.preTokens }),
          },
        ]
      : [],
  );
  const all: SessionInsightsCompaction[] = [...earlier, ...journaled];
  for (const [index, compaction] of all.entries()) {
    const nextMs = all[index + 1]?.atMs ?? Number.POSITIVE_INFINITY;
    const after = own.find((request) => request.atMs >= compaction.atMs && request.inputTokens > 0);
    if (after && after.atMs < nextMs) compaction.afterTokens = after.inputTokens;
  }
  return all;
}

function growthSource(event: ChatEvent): SessionGrowthSource {
  if (event.kind === "message") return "messages";
  return event.kind === "compaction" ? "replies" : event.kind;
}

/**
 * Splits what each request added over the tool calls and messages stored since the one before,
 * by their size. When they are worth more tokens than the context grew, they share the growth;
 * what they do not explain is the agent's own replies and thinking.
 */
function summarizeGrowth(
  own: readonly OwnRequest[],
  events: readonly ChatEvent[],
  label: SummaryInput["label"],
): SessionInsightsGrowth {
  const totals = new Map<SessionGrowthSource, number>();
  const add = (source: SessionGrowthSource, tokens: number) =>
    totals.set(source, (totals.get(source) ?? 0) + tokens);
  const jumps: { request: OwnRequest; since: readonly ChatEvent[] }[] = [];
  for (const request of own) {
    if (request.addedTokens === 0) continue;
    const since = eventsBetween(events, request.previousAtMs, request.atMs).filter(
      (event) => event.kind !== "compaction",
    );
    const estimated = since.reduce((sum, event) => sum + event.size / CHARS_PER_TOKEN, 0);
    const scale = estimated > request.addedTokens ? request.addedTokens / estimated : 1;
    for (const event of since) add(growthSource(event), (event.size / CHARS_PER_TOKEN) * scale);
    add("replies", request.addedTokens - estimated * scale);
    if (request.addedTokens >= JUMP_MIN_TOKENS) jumps.push({ request, since });
  }
  return {
    sources: [...totals]
      .map(([source, tokens]) => ({ source, tokens: Math.round(tokens) }))
      .filter((entry) => entry.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens),
    jumps: jumps
      .sort((a, b) => b.request.addedTokens - a.request.addedTokens)
      .slice(0, JUMP_LIMIT)
      .map(({ request, since }) => {
        const largest = since.reduce<ChatEvent | null>(
          (best, event) => (best && best.size >= event.size ? best : event),
          null,
        );
        // Growth the stored rows are too small to explain came from the agent itself.
        const explains =
          largest !== null && largest.size / CHARS_PER_TOKEN >= request.addedTokens / 4;
        const name = explains ? label(largest) : undefined;
        const jump: SessionInsightsGrowth["jumps"][number] = {
          atMs: request.atMs,
          addedTokens: request.addedTokens,
          contextTokens: request.inputTokens,
          source: explains ? growthSource(largest) : "replies",
          others: explains ? since.length - 1 : 0,
        };
        if (name) jump.label = name;
        return jump;
      }),
  };
}

/** `actions` and `prompt` are filled in for the picked turns alone. */
interface Turn extends Omit<SessionInsightsTurn, "actions" | "prompt"> {
  promptAfterMs: number;
}

function buildTurns(
  own: readonly OwnRequest[],
  spans: readonly TimeSpan[],
  price: RequestPricer,
): Turn[] {
  const turns: Turn[] = [];
  for (const request of own) {
    let turn = turns.at(-1);
    if (!turn || request.entry.kind === "turn") {
      turn = {
        startMs: request.atMs,
        endMs: spans[turns.length]?.endMs ?? request.atMs,
        requests: 0,
        misses: 0,
        addedTokens: 0,
        contextTokens: 0,
        promptAfterMs: request.previousAtMs,
      };
      turns.push(turn);
    }
    turn.requests += 1;
    turn.addedTokens += request.addedTokens;
    if (request.inputTokens > 0) turn.contextTokens = request.inputTokens;
    if (isAvoidablePromptCacheMiss(request.entry)) turn.misses += 1;
    const usd = price(request.entry);
    if (usd !== null) turn.costUsd = (turn.costUsd ?? 0) + usd;
  }
  return turns;
}

/** The turns worth a look: the longest, the costliest and the ones that added most context. */
function pickTurns(
  turns: readonly Turn[],
  events: readonly ChatEvent[],
  label: SummaryInput["label"],
): SessionInsightsTurn[] {
  const rankings: ((turn: Turn) => number)[] = [
    (turn) => turn.endMs - turn.startMs,
    (turn) => turn.costUsd ?? 0,
    (turn) => turn.addedTokens,
  ];
  const picked = new Set(
    rankings.flatMap((rank) =>
      [...turns]
        .sort((a, b) => rank(b) - rank(a))
        .slice(0, TURNS_PER_RANKING)
        .filter((turn) => rank(turn) > 0),
    ),
  );
  return [...picked].map((turn) => {
    const opener = eventsBetween(events, turn.promptAfterMs, turn.startMs).findLast(
      (event) => event.kind === "message",
    );
    const prompt = opener ? label(opener) : undefined;
    const listed: SessionInsightsTurn = {
      startMs: turn.startMs,
      endMs: turn.endMs,
      requests: turn.requests,
      actions: eventsBetween(events, turn.startMs, turn.endMs).filter(isAction).length,
      misses: turn.misses,
      addedTokens: turn.addedTokens,
      contextTokens: turn.contextTokens,
    };
    if (prompt) listed.prompt = prompt;
    if (turn.costUsd !== undefined) listed.costUsd = turn.costUsd;
    return listed;
  });
}

function isAction(event: ChatEvent): boolean {
  return event.kind !== "message" && event.kind !== "compaction";
}

type SlotCount = Exclude<keyof SessionInsightsSlot, "startMs">;

/** Collects the slots of the time axis; one that nothing touched never exists. */
class SlotTable {
  private readonly slots = new Map<number, SessionInsightsSlot>();

  constructor(readonly grid: ReturnType<typeof gridFor>) {}

  at(ms: number): SessionInsightsSlot {
    const startMs = this.grid.slotStart(ms);
    let slot = this.slots.get(startMs);
    if (!slot) {
      slot = { startMs };
      this.slots.set(startMs, slot);
    }
    return slot;
  }

  add(ms: number, key: SlotCount, amount = 1): void {
    const slot = this.at(ms);
    slot[key] = (slot[key] ?? 0) + amount;
  }

  addActive(span: TimeSpan): void {
    let ms = span.startMs;
    while (ms < span.endMs) {
      const end = Math.min(span.endMs, this.grid.slotStart(ms) + this.grid.slotMs);
      this.add(ms, "activeMs", end - ms);
      ms = end;
    }
  }

  list(): SessionInsightsSlot[] {
    return [...this.slots.values()].sort((a, b) => a.startMs - b.startMs);
  }
}

function clip(span: TimeSpan, range: TimeSpan): TimeSpan | null {
  const startMs = Math.max(span.startMs, range.startMs);
  const endMs = Math.min(span.endMs, range.endMs);
  return endMs > startMs ? { startMs, endMs } : null;
}

function resolveSession(input: SummaryInput, own: readonly OwnRequest[]): TimeSpan | null {
  const { record } = input;
  const lastRequest = record.requests.at(-1);
  const starts = [record.chatStartMs, record.events[0]?.atMs, own[0]?.atMs].filter(
    (ms): ms is number => typeof ms === "number",
  );
  if (starts.length === 0) return null;
  const startMs = Math.min(...starts);
  const endMs = Math.max(
    startMs,
    record.events.at(-1)?.atMs ?? startMs,
    lastRequest ? Date.parse(lastRequest.at) : startMs,
    input.busy ? input.nowMs : startMs,
  );
  return { startMs, endMs };
}

/** The part of the session asked for, and which moments belong to it. */
function resolveRange(
  session: TimeSpan,
  scope: Pick<SummaryScope, "fromMs" | "toMs" | "lastMs">,
): { range: TimeSpan; inRange: InRange } {
  const fromMs = scope.lastMs === undefined ? scope.fromMs : session.endMs - scope.lastMs;
  const startMs = Math.min(Math.max(session.startMs, fromMs ?? 0), session.endMs);
  const endMs = Math.max(startMs, Math.min(session.endMs, scope.toMs ?? session.endMs));
  // Ranges are half open so neighbours never share a moment; the session's end has no neighbour.
  const inRange = (ms: number) =>
    ms >= startMs && (ms < endMs || (ms === endMs && endMs === session.endMs));
  return { range: { startMs, endMs }, inRange };
}

function countRequests(
  requests: readonly PromptCacheHistoryEntry[],
): Pick<
  SessionInsights["totals"],
  "requests" | "hits" | "misses" | "warmUps" | "readTokens" | "writeTokens" | "cachedShare"
> {
  let readTokens = 0;
  let writeTokens = 0;
  let inputTokens = 0;
  let counted = 0;
  let hits = 0;
  let misses = 0;
  let warmUps = 0;
  for (const entry of requests) {
    if (isUncountedPromptCacheRequest(entry)) continue;
    readTokens += entry.readTokens;
    writeTokens += entry.writeTokens;
    inputTokens += promptCacheInputTokens(entry);
    if (entry.kind === "warm-up") warmUps += 1;
    // A fresh session's first request had no cache to hit.
    if (entry.gapMs === null) continue;
    counted += 1;
    if (isPromptCacheHit(entry)) hits += 1;
    if (isAvoidablePromptCacheMiss(entry)) misses += 1;
  }
  return {
    requests: counted,
    hits,
    misses,
    warmUps,
    readTokens,
    writeTokens,
    cachedShare: inputTokens > 0 ? readTokens / inputTokens : 0,
  };
}

function summarizeWithoutCache(
  requests: readonly PromptCacheHistoryEntry[],
): Pick<SessionInsights, "withoutCache"> {
  const without = requests.filter(hasNoPromptCache);
  if (without.length === 0) return {};
  const models = [...new Set(without.flatMap((entry) => (entry.model ? [entry.model] : [])))];
  return { withoutCache: { requests: without.length, models } };
}

function fillSlots(input: {
  range: TimeSpan;
  maxSlots: number;
  utcOffsetMinutes?: number;
  price: RequestPricer;
  active: readonly TimeSpan[];
  events: readonly ChatEvent[];
  compactions: readonly SessionInsightsCompaction[];
  requests: readonly PromptCacheHistoryEntry[];
  own: readonly OwnRequest[];
}): SlotTable {
  const slots = new SlotTable(
    gridFor({
      ...input.range,
      maxSlots: Math.max(2, input.maxSlots),
      utcOffsetMinutes: input.utcOffsetMinutes ?? 0,
    }),
  );
  for (const span of input.active) slots.addActive(span);
  for (const event of input.events) {
    if (event.kind === "compaction") continue;
    slots.add(event.atMs, event.kind === "message" ? "messages" : event.kind);
    if (event.failed) slots.add(event.atMs, "failedActions");
  }
  for (const compaction of input.compactions) slots.add(compaction.atMs, "compactions");
  for (const entry of input.requests) {
    const atMs = Date.parse(entry.at);
    const warmUp = entry.kind === "warm-up";
    // The same requests as the list under the chart, which leaves the uncounted ones out.
    if (!isUncountedPromptCacheRequest(entry)) slots.add(atMs, warmUp ? "warmUps" : "requests");
    if (isAvoidablePromptCacheMiss(entry)) slots.add(atMs, "misses");
    const usd = input.price(entry);
    if (!usd) continue;
    slots.add(atMs, "costUsd", usd);
    if (warmUp) slots.add(atMs, "warmUpCostUsd", usd);
  }
  for (const request of input.own) {
    if (request.inputTokens === 0) continue;
    const slot = slots.at(request.atMs);
    slot.contextTokens = request.inputTokens;
    slot.peakContextTokens = Math.max(slot.peakContextTokens ?? 0, request.inputTokens);
  }
  return slots;
}

/** What the answer does not cover: actions still being read, requests from before the journal. */
function describeCoverage(
  record: SessionRecord,
  session: TimeSpan,
  range: TimeSpan,
): Pick<SessionInsights, "reading" | "requestsFromMs"> {
  const { readFromMs } = record;
  const first = record.requests[0];
  const firstMs = first ? Date.parse(first.at) : session.startMs;
  const startsLate =
    first !== undefined &&
    (first.gapMs !== null || firstMs - session.startMs > JOURNAL_START_SLACK_MS);
  return {
    ...(readFromMs !== null && readFromMs > range.startMs ? { reading: { readFromMs } } : {}),
    ...(startsLate && firstMs > range.startMs ? { requestsFromMs: firstMs } : {}),
  };
}

/**
 * Requests whose growth the stored chat can explain. Before `readFromMs` a tool call may simply
 * not be read yet, so nothing is blamed on it.
 */
function explainable(own: readonly OwnRequest[], readFromMs: number | null): readonly OwnRequest[] {
  return readFromMs === null ? own : own.filter((request) => request.previousAtMs >= readFromMs);
}

/** Null when nothing was recorded for the session yet. */
export function summarizeSession(input: SummaryInput): SessionInsights | null {
  const { record } = input;
  const own = toOwnRequests(record.requests);
  const session = resolveSession(input, own);
  if (!session) return null;
  const { range, inRange } = resolveRange(session, input);
  const price = createRequestPricer({
    fallbackModel: input.model,
    fallbackTtl: input.cacheWindowMs > FIVE_MINUTE_CACHE_WINDOW_MS ? "1h" : "5m",
  });

  const requests = record.requests.filter((entry) => inRange(Date.parse(entry.at)));
  const ownInRange = own.filter((request) => inRange(request.atMs));
  const events = record.events.filter((event) => inRange(event.atMs));
  const compactions = mergeCompactions(record, own).filter((entry) => inRange(entry.atMs));
  const activity = splitSessionActivity({
    requests: record.requests,
    busy: input.busy,
    nowMs: input.nowMs,
  });
  const active = activity.turns.flatMap((turn) => clip(turn, range) ?? []);
  const gaps = activity.gaps.filter((gap) => inRange(gap.endMs));

  // Work without a prompt cache is work, so the chart, the turns and the gaps keep it. It leaves
  // the agent's cache as it was, so what a cache window would have done is judged without it.
  const cached = record.requests.filter((entry) => !hasNoPromptCache(entry));
  const cacheGaps = splitSessionActivity({
    requests: cached,
    busy: input.busy,
    nowMs: input.nowMs,
  }).gaps.filter((gap) => inRange(gap.endMs));

  const slots = fillSlots({
    ...input,
    range,
    price,
    active,
    events,
    compactions,
    requests,
    own: ownInRange,
  });

  const turns = buildTurns(own, activity.turns, price).filter(
    (turn) => inRange(turn.startMs) || clip(turn, range) !== null,
  );
  const cost = summarizeCost({
    requests,
    price,
    cacheWindowMs: input.cacheWindowMs,
    nowMs: input.nowMs,
  });
  const opening = own.findLast(
    (request) => request.atMs < range.startMs && request.inputTokens > 0,
  );
  const actions = events.filter(isAction);
  return {
    session,
    range,
    slotMs: slots.grid.slotMs,
    slots: slots.list(),
    ...(opening ? { openingContextTokens: opening.inputTokens } : {}),
    ...describeCoverage(record, session, range),
    totals: {
      ...countRequests(requests),
      activeMs: active.reduce((sum, span) => sum + span.endMs - span.startMs, 0),
      actions: actions.length,
      failedActions: actions.filter((event) => event.failed).length,
      messages: events.filter((event) => event.kind === "message").length,
      compactions: compactions.length,
      peakContextTokens: ownInRange.reduce(
        (peak, request) => Math.max(peak, request.inputTokens),
        opening?.inputTokens ?? 0,
      ),
    },
    cost,
    growth: summarizeGrowth(explainable(ownInRange, record.readFromMs), record.events, input.label),
    turns: pickTurns(turns, record.events, input.label),
    compactions: compactions.toReversed().slice(0, COMPACTION_LIMIT),
    gaps: countGaps(gaps),
    strategies:
      cost.workUsd > 0 && cacheGaps.length > 0
        ? compareCacheStrategies({
            requests: cached.filter((entry) => inRange(Date.parse(entry.at))),
            gaps: cacheGaps,
            price,
          })
        : [],
    ...summarizeWithoutCache(requests),
    ...(requests.some((entry) => entry.writeInferred) ? { writesInferred: true } : {}),
  };
}
