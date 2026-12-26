import { continuesProjectedTrigger, isTurnBoundary, isTurnTrigger } from "../turn-membership";
import {
  getStreamItemMessageId,
  getAssistantReply,
  type StreamItem,
  type ThoughtItem,
  type TimelinePosition,
  type ToolCallItem,
  type TurnSummaryItem,
} from "@/types/stream";
import { summarizeToolCalls, type OverviewSummary } from "@/tool-calls/detail-level/overview/model";

/** The turn still running, and the ids of the calls the reader could have opened inside it. */
export interface LiveTurnInfo {
  hostId: string;
  callIds: readonly string[];
}

export interface TurnCollapse {
  tail: StreamItem[];
  /** Rows of expanded turns, which render inside the turn's indent rail. */
  nestedItemIds: ReadonlySet<string>;
  /** The host of the turn a folded message belongs to, for surfaces that must reveal it. */
  hostIdByFoldedMessageId: ReadonlyMap<string, string>;
  /** Mounted rows replaced by a closed turn's host, for preserving the reading position. */
  hostIdByHiddenRowId: ReadonlyMap<string, string>;
  /**
   * The summary rows by host. A mounted row renders again only when its item changes, so a fold
   * keeps the previous row object for a turn whose work and open state are unchanged.
   */
  summaryRowsByHostId: ReadonlyMap<string, TurnSummaryItem>;
  /** The latest turn while it is running. Its rows render flat and fold when it ends. */
  liveTurn: LiveTurnInfo | null;
}

export interface CollapseTurnsInput {
  tail: StreamItem[];
  /** The latest turn is still producing output, so it stays unfolded. */
  isLatestTurnOpen: boolean;
  expandedHostIds: ReadonlySet<string>;
  /** Turns that ended with a tool call or group open; they stay as they ran. */
  unfoldedHostIds: ReadonlySet<string>;
  /** The calls a tool-call group row stands for; undefined for a single call. */
  getGroupedCalls: (itemId: string) => readonly (ToolCallItem | ThoughtItem)[] | undefined;
  /** The previous fold of the same history, whose unchanged summary rows are reused. */
  previousSummaryRowsByHostId: ReadonlyMap<string, TurnSummaryItem>;
  /**
   * Whether a host's turn takes in the turns the agent then started on its own (a task
   * notification, a background wake) up to the next input, rather than ending at its own run.
   */
  spansWakes?: (host: StreamItem) => boolean;
}

const EMPTY_IDS: ReadonlySet<string> = new Set();
const EMPTY_ROWS: ReadonlyMap<string, TurnSummaryItem> = new Map();
const EMPTY_HOSTS: ReadonlyMap<string, string> = new Map();

function summarizeTurn(
  items: readonly StreamItem[],
  getGroupedCalls: CollapseTurnsInput["getGroupedCalls"],
): OverviewSummary {
  const calls: (ToolCallItem | ThoughtItem)[] = [];
  const countedSources = new Set<string>();
  for (const item of items) {
    const source = item.kind === "plugin" ? item.source : item;
    if (!source || (source.kind !== "tool_call" && source.kind !== "thought")) continue;
    if (isTurnTrigger(source) || countedSources.has(source.id)) continue;
    // One source tool call can render as several plugin cards.
    countedSources.add(source.id);
    calls.push(...(getGroupedCalls(source.id) ?? [source]));
  }
  return summarizeToolCalls(calls);
}

function hasWork(tools: OverviewSummary): boolean {
  const { paseoActions, thoughtCount: _thoughtCount, ...counts } = tools;
  return Object.keys(paseoActions).length > 0 || Object.values(counts).some((count) => count > 0);
}

function hasSameWork(a: OverviewSummary, b: OverviewSummary): boolean {
  const { paseoActions: actionsA, ...countsA } = a;
  const { paseoActions: actionsB, ...countsB } = b;
  return hasSameCounts(countsA, countsB) && hasSameCounts(actionsA, actionsB);
}

function hasSamePosition(a: TimelinePosition | undefined, b: TimelinePosition | undefined) {
  return a === b || (a !== undefined && b !== undefined && a.epoch === b.epoch && a.seq === b.seq);
}

function hasSameCounts(a: Record<string, number>, b: Record<string, number>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function summaryRow(
  host: StreamItem,
  expanded: boolean,
  tools: OverviewSummary,
  previous: TurnSummaryItem | undefined,
): TurnSummaryItem {
  if (
    previous &&
    previous.expanded === expanded &&
    hasSameWork(previous.tools, tools) &&
    hasSamePosition(previous.timelineCursor, host.timelineCursor)
  ) {
    return previous;
  }
  return {
    kind: "turn_summary",
    id: `turn-summary:${host.id}`,
    // The row stands at its host's place in the timeline, so the reading position over it
    // still resolves to the turn's prompt.
    ...(host.timelineCursor !== undefined ? { timelineCursor: host.timelineCursor } : {}),
    ...(host.turnId !== undefined ? { turnId: host.turnId } : {}),
    timestamp: host.timestamp,
    hostId: host.id,
    expanded,
    tools,
  };
}

function staysVisibleWhenCollapsed(item: StreamItem): boolean {
  return isTurnTrigger(item) || item.kind === "compaction" || item.kind === "provider_switch";
}

function canHostSummary(item: StreamItem): boolean {
  return (
    item.kind === "user_message" ||
    item.kind === "tool_call" ||
    (item.kind === "plugin" && isTurnTrigger(item))
  );
}

const ONLY_PUNCTUATION_OR_SPACE = /^[\p{P}\s]*$/u;
const MARKDOWN_IMAGE = /!\[[^\]]*\]\([^)]+\)/;

function isPunctuationOnlyReply(item: StreamItem): boolean {
  const reply = getAssistantReply(item);
  if (!reply) return false;
  if (MARKDOWN_IMAGE.test(reply.text)) return false;
  return ONLY_PUNCTUATION_OR_SPACE.test(reply.text);
}

function findLastReplyIndex(tail: StreamItem[], start: number, end: number): number {
  for (let index = end - 1; index >= start; index -= 1) {
    const item = tail[index]!;
    if (!getAssistantReply(item) || isPunctuationOnlyReply(item)) continue;
    const messageId = getStreamItemMessageId(item);
    // A transformer can split one reply into several cards; keep the whole reply visible.
    while (index > start) {
      const previous = tail[index - 1]!;
      if (!getAssistantReply(previous) || getStreamItemMessageId(previous) !== messageId) break;
      index -= 1;
    }
    return index;
  }
  return -1;
}

/** The exclusive end of the visible reply starting at `replyIndex`. */
function findReplyEnd(tail: StreamItem[], replyIndex: number, turnEnd: number): number {
  const messageId = getStreamItemMessageId(tail[replyIndex]!);
  let end = replyIndex + 1;
  while (end < turnEnd) {
    const item = tail[end]!;
    if (!getAssistantReply(item) || getStreamItemMessageId(item) !== messageId) break;
    end += 1;
  }
  return end;
}

function collectCallIds(
  items: readonly StreamItem[],
  getGroupedCalls: CollapseTurnsInput["getGroupedCalls"],
): string[] {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.kind !== "tool_call" && item.kind !== "thought") continue;
    if (isTurnTrigger(item)) continue;
    ids.add(item.id);
    for (const call of getGroupedCalls(item.id) ?? []) ids.add(call.id);
  }
  return [...ids];
}

/** The first row after `start` that opens another turn, or `end`. */
function nextTurnStart(tail: StreamItem[], start: number, end: number): number {
  for (let index = start + 1; index < end; index += 1) {
    if (isTurnBoundary(tail[index - 1]!, tail[index]!)) return index;
  }
  return end;
}

/** The first row of the run's last turn, or `start` when the run is one turn. */
function lastTurnStart(tail: StreamItem[], start: number, end: number): number {
  for (let index = end - 1; index > start; index -= 1) {
    if (isTurnBoundary(tail[index - 1]!, tail[index]!)) return index;
  }
  return start;
}

/**
 * Folds each answered turn behind a summary row under its user message: everything the agent
 * did before its last message collapses into that row, and the last message stays in the chat.
 * A turn folds only once it is complete, its user message is loaded, and it sent messages or
 * called tools before its reply. Reasoning is revealed only when the turn opens. The running
 * turn is not folded; it reports the calls inside it so the view can leave it as it ran when
 * the reader had one open.
 */
export function collapseTurns(input: CollapseTurnsInput): TurnCollapse {
  const { tail } = input;
  const output: StreamItem[] = [];
  const summaryRowsByHostId = new Map<string, TurnSummaryItem>();
  const nestedItemIds = new Set<string>();
  const hostIdByFoldedMessageId = new Map<string, string>();
  const hostIdByHiddenRowId = new Map<string, string>();
  let liveTurn: LiveTurnInfo | null = null;

  let runStart = 0;
  const flushRun = (runEnd: number) => {
    const host = tail[runStart - 1];
    const isClosed = runEnd < tail.length || !input.isLatestTurnOpen;
    const hasHost = host && canHostSummary(host);
    if (hasHost && !isClosed) {
      liveTurn = {
        hostId: host.id,
        callIds: collectCallIds(tail.slice(runStart, runEnd), input.getGroupedCalls),
      };
    }
    // A run that spans wakes and is still working folds the turns it finished; the live one
    // stays open below them.
    const foldEnd =
      runEnd === tail.length && input.isLatestTurnOpen
        ? lastTurnStart(tail, runStart, runEnd)
        : runEnd;
    const replyIndex = findLastReplyIndex(tail, runStart, foldEnd);
    const hasAnyReply =
      replyIndex >= 0 ||
      tail.slice(runStart, foldEnd).some((item) => getAssistantReply(item) !== null);
    if (!hasHost || !hasAnyReply || input.unfoldedHostIds.has(host.id)) {
      output.push(...tail.slice(runStart, runEnd));
      return;
    }
    let replySpanStart = foldEnd;
    let replySpanEnd = foldEnd;
    if (replyIndex >= 0) {
      const turnEnd = nextTurnStart(tail, replyIndex, foldEnd);
      const visibleReplyEnd = findReplyEnd(tail, replyIndex, turnEnd);
      const hasTrailingFoldedReply = tail
        .slice(visibleReplyEnd, turnEnd)
        .some((item) => getAssistantReply(item) !== null);
      // The reply keeps the rows after it in its own turn unless a punctuation-only reply
      // followed it; in that case fold the trailing work and "." into the summary row too.
      replySpanStart = replyIndex;
      replySpanEnd = hasTrailingFoldedReply ? visibleReplyEnd : turnEnd;
    }
    const before = tail.slice(runStart, replySpanStart);
    const after = tail.slice(replySpanEnd, foldEnd);
    const folded = after.length ? [...before, ...after] : before;
    if (folded.length === 0) {
      output.push(...tail.slice(runStart, runEnd));
      return;
    }
    const tools = summarizeTurn(folded, input.getGroupedCalls);
    if (!hasWork(tools) && !folded.some((item) => getAssistantReply(item))) {
      output.push(...tail.slice(runStart, runEnd));
      return;
    }
    const expanded = input.expandedHostIds.has(host.id);
    const summary = summaryRow(
      host,
      expanded,
      tools,
      input.previousSummaryRowsByHostId.get(host.id),
    );
    summaryRowsByHostId.set(host.id, summary);
    const reveal = (items: StreamItem[]) =>
      expanded
        ? items.flatMap<StreamItem>((item) =>
            item.kind === "tool_call" || item.kind === "thought"
              ? [...(input.getGroupedCalls(item.id) ?? [item])]
              : [item],
          )
        : items;
    const shown = (items: StreamItem[]) => {
      const revealed = reveal(items);
      for (const item of revealed) {
        if (staysVisibleWhenCollapsed(item)) continue;
        hostIdByFoldedMessageId.set(getStreamItemMessageId(item), host.id);
        if (expanded) nestedItemIds.add(item.id);
        else hostIdByHiddenRowId.set(item.id, host.id);
      }
      return expanded ? revealed : revealed.filter((item) => staysVisibleWhenCollapsed(item));
    };
    output.push(summary, ...shown(before));
    output.push(...tail.slice(replySpanStart, replySpanEnd));
    output.push(...shown(after));
    output.push(...tail.slice(foldEnd, runEnd));
  };

  for (let index = 0; index < tail.length; index += 1) {
    const item = tail[index]!;
    const previous = tail[index - 1] ?? null;
    if (index === runStart && previous && continuesProjectedTrigger(previous, item)) {
      output.push(item);
      runStart = index + 1;
      continue;
    }
    if (!(index === 0 && isTurnTrigger(item)) && !isTurnBoundary(previous, item)) continue;
    // A turn the agent started on its own belongs to a host whose turn spans wakes.
    const host = tail[runStart - 1];
    if (!isTurnTrigger(item) && host && input.spansWakes?.(host)) continue;
    flushRun(index);
    output.push(item);
    runStart = index + 1;
  }
  flushRun(tail.length);

  if (summaryRowsByHostId.size === 0) {
    return {
      tail,
      nestedItemIds: EMPTY_IDS,
      hostIdByFoldedMessageId: EMPTY_HOSTS,
      hostIdByHiddenRowId: EMPTY_HOSTS,
      summaryRowsByHostId: EMPTY_ROWS,
      liveTurn,
    };
  }
  return {
    tail: output,
    nestedItemIds,
    hostIdByFoldedMessageId,
    hostIdByHiddenRowId,
    summaryRowsByHostId,
    liveTurn,
  };
}
