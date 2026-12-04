import { isTurnBoundary } from "./turn-membership";
import type { AgentMessagesDisplay, ChatDisplay } from "@/hooks/use-settings";
import type { TimelineItemTransform } from "@/plugins/timeline/model";
import { projectPluginTimelineItems } from "@/plugins/timeline/projection";
import {
  prepareToolCallHistory,
  projectToolCallDetailLevel,
  type PreparedToolCallHistory,
  type ToolCallDetailLevel,
  type ToolCallDetailProjection,
} from "@/tool-calls/detail-level/projection";
import type { AgentMessage } from "@getpaseo/protocol/agent-message";
import { legacyAgentNotificationToolCall } from "@getpaseo/protocol/paseo-tool-presentation/index";
import {
  finalizeActiveThoughts,
  getIncomingAgentMessage,
  isAgentToolCallItem,
  type AgentToolCallItem,
  type StreamItem,
  type UserMessageItem,
} from "@/types/stream";
import { collapseTurns, type TurnCollapse } from "./turn-collapse/model";
import type { ReadingRowReplacements } from "./reading-anchor";
import {
  foldAgentMessages,
  isFoldedAgentRow,
  type AgentMessageFold,
  type AgentMessageFoldState,
} from "./agent-message-fold/model";

interface PresentationInput {
  tail: StreamItem[];
  head: StreamItem[];
  transform: TimelineItemTransform | undefined;
  display: ChatDisplay;
  autoExpandReasoning?: boolean;
  /** User messages whose collapsed turn the reader opened. */
  expandedTurnHostIds: ReadonlySet<string>;
  /** User messages whose turn ended with a tool call or group open and stays as it ran. */
  unfoldedTurnHostIds?: ReadonlySet<string>;
  isTurnActive: boolean;
  activeTurnId?: string | null;
  hasPendingPermission?: boolean;
  /** How rows from other agents render; omitted, they render as sent. */
  agentMessages?: { display: AgentMessagesDisplay; state: AgentMessageFoldState };
}

export interface StreamPresentation extends ToolCallDetailProjection {
  turns: Omit<TurnCollapse, "tail">;
  agentMessages: Omit<AgentMessageFold, "rows">;
  readingRowReplacements: ReadingRowReplacements;
}

function groupedRowHosts(
  rows: readonly StreamItem[],
  groups: ToolCallDetailProjection["groupsByHostId"],
): ReadonlyMap<string, string> {
  const hosts = new Map<string, string>();
  for (const row of rows) {
    const group = groups.get(row.id);
    if (!group) continue;
    for (const call of group.run.calls) {
      if (call.id !== row.id) hosts.set(call.id, row.id);
    }
  }
  return hosts;
}

const NO_HOSTS: ReadonlySet<string> = new Set();

const NO_COLLAPSED_TURNS: StreamPresentation["turns"] = collapseTurns({
  tail: [],
  isLatestTurnOpen: false,
  expandedHostIds: NO_HOSTS,
  unfoldedHostIds: NO_HOSTS,
  getGroupedCalls: () => undefined,
  previousSummaryRowsByHostId: new Map(),
});

function isLatestTurnOpenInStream(
  tail: readonly StreamItem[],
  head: readonly StreamItem[],
  isTurnActive: boolean,
  activeTurnId: string | null | undefined,
): boolean {
  const last = tail.at(-1) ?? null;
  const first = head[0] ?? null;
  const activeTurnIsAnother = Boolean(activeTurnId && last?.turnId && activeTurnId !== last.turnId);
  if (first) {
    return !isTurnBoundary(last, first) && !activeTurnIsAnother;
  }
  return isTurnActive && (last?.turnId === undefined || activeTurnId === last.turnId);
}

function resolveThoughtActivity(input: PresentationInput) {
  const latest = input.head.at(-1) ?? input.tail.at(-1);
  const thoughtTurn = latest?.kind === "thought" ? latest.turnId : undefined;
  const identified = thoughtTurn !== undefined && input.activeTurnId !== undefined;
  const replaced = identified && thoughtTurn !== input.activeTurnId;
  const active = input.isTurnActive && !replaced;
  const streaming = active && !input.hasPendingPermission;
  // Cache restore puts the former live head in history. A directory-only
  // completion still has to reach plugins before they project those rows.
  const retained = input.tail.at(-1);
  const cachedThinking = retained?.kind === "thought" && retained.status === "loading";
  const historyIsLatest = input.head.length === 0;
  const keepLatest = streaming && cachedThinking && historyIsLatest;
  return { active, streaming, activeHistoryThought: keepLatest ? retained : undefined };
}

/** Source messages reach plugins before display projection. */
export function createStreamPresentation() {
  const userMessageCache = new WeakMap<UserMessageItem, UserMessageItem>();
  const legacyNotificationCache = new WeakMap<AgentToolCallItem, AgentToolCallItem>();

  function presentUserMessage(item: UserMessageItem): UserMessageItem {
    const cached = userMessageCache.get(item);
    if (cached) return cached;

    // Recognize the complete voice envelope, including older messages without the
    // instruction suffix. Leave quoted examples and unrelated XML untouched.
    const spokenInput =
      /^\s*<spoken-input>([\s\S]*?)<\/spoken-input>(?:\s*<instruction>This message was spoken by the user\.[\s\S]*?<\/instruction>)?\s*$/.exec(
        item.text,
      );
    const projected = spokenInput ? { ...item, text: spokenInput[1].trim() } : item;
    userMessageCache.set(item, projected);
    return projected;
  }

  // COMPAT(agentNotificationMetadata): added in v0.18.1, remove after 2027-06-01.
  function presentLegacyNotification(item: AgentToolCallItem, message: AgentMessage): StreamItem {
    const cached = legacyNotificationCache.get(item);
    if (cached) return cached;
    const { agentMessage: _legacy, ...data } = item.payload.data;
    const presented: AgentToolCallItem = {
      ...item,
      payload: { source: "agent", data: { ...data, ...legacyAgentNotificationToolCall(message) } },
    };
    legacyNotificationCache.set(item, presented);
    return presented;
  }

  let historySource: StreamItem[] | undefined;
  let historyThought: StreamItem | undefined;
  let historyTransform: TimelineItemTransform | undefined;
  let historyRows: StreamItem[] = [];
  let preparedTail: StreamItem[] | undefined;
  let preparedAutoExpandReasoning: boolean | undefined;
  let preparedLevel: ToolCallDetailLevel | undefined;
  let preparedHistory: PreparedToolCallHistory | null = null;
  let historyGroupHosts: ReadonlyMap<string, string> = new Map();
  let collapsedSource: StreamItem[] | undefined;
  let collapsedIsLatestTurnOpen = false;
  let collapsedExpandedHostIds: ReadonlySet<string> | undefined;
  let collapsedUnfoldedHostIds: ReadonlySet<string> | undefined;
  let collapsedAgentMessages: PresentationInput["agentMessages"];
  let collapsed: TurnCollapse | undefined;
  let foldedSource: StreamItem[] | undefined;
  let foldedInput: PresentationInput["agentMessages"];
  let folded: AgentMessageFold | undefined;

  const NO_FOLD_STATE: AgentMessageFoldState = { toggledIds: new Set(), openGroupIds: new Set() };
  function fold(rows: StreamItem[], input: PresentationInput["agentMessages"]): AgentMessageFold {
    return foldAgentMessages({
      rows,
      display: input?.display ?? "expanded",
      state: input?.state ?? NO_FOLD_STATE,
    });
  }

  /** Folds retained and live rows apart, so a live update never refolds history. */
  function foldAgentRows(
    result: Omit<StreamPresentation, "readingRowReplacements" | "agentMessages">,
    input: PresentationInput,
  ): Omit<StreamPresentation, "readingRowReplacements"> {
    if (!folded || foldedSource !== result.tail || foldedInput !== input.agentMessages) {
      folded = fold(result.tail, input.agentMessages);
      foldedSource = result.tail;
      foldedInput = input.agentMessages;
    }
    const tail = folded;
    const head = fold(result.head, input.agentMessages);
    const merge = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) =>
      b.size === 0 ? a : new Map([...a, ...b]);
    return {
      ...result,
      tail: tail.rows,
      head: head.rows,
      agentMessages: {
        hostIdByHiddenRowId: merge(tail.hostIdByHiddenRowId, head.hostIdByHiddenRowId),
        hostIdByFoldedMessageId: merge(tail.hostIdByFoldedMessageId, head.hostIdByFoldedMessageId),
      },
    };
  }

  function presentRows(item: StreamItem): StreamItem[] {
    if (isAgentToolCallItem(item)) {
      const message = getIncomingAgentMessage(item);
      if (message) {
        return [
          {
            kind: "user_message",
            id: item.id,
            turnId: item.turnId,
            timelineCursor: item.timelineCursor,
            timestamp: item.timestamp,
            text: message.text,
            sender: message.sender,
          },
        ];
      }
      const legacy = item.payload.data.agentMessage;
      if (legacy) return [presentLegacyNotification(item, legacy)];
    }
    return [item.kind === "user_message" ? presentUserMessage(item) : item];
  }

  function isLatestTurnOpenForProjection(
    projection: ToolCallDetailProjection,
    input: PresentationInput,
  ): boolean {
    const last = projection.tail.at(-1) ?? null;
    const first = projection.head[0] ?? null;
    const activeTurnIsAnother = Boolean(
      input.activeTurnId && last?.turnId && input.activeTurnId !== last.turnId,
    );
    // Without head rows, the latest retained turn is live only while the active run is that
    // turn. A run that has not opened yet carries no id and belongs to the next turn.
    return first
      ? !isTurnBoundary(last, first) && !activeTurnIsAnother
      : input.isTurnActive && (last?.turnId === undefined || input.activeTurnId === last.turnId);
  }

  function collapse(
    projection: ToolCallDetailProjection,
    input: PresentationInput,
  ): Omit<StreamPresentation, "readingRowReplacements" | "agentMessages"> {
    if (input.display !== "collapseTurns") {
      return { ...projection, turns: NO_COLLAPSED_TURNS };
    }
    const isLatestTurnOpen = isLatestTurnOpenInStream(
      projection.tail,
      projection.head,
      input.isTurnActive,
      input.activeTurnId,
    );
    if (
      !collapsed ||
      collapsedSource !== projection.tail ||
      collapsedIsLatestTurnOpen !== isLatestTurnOpen ||
      collapsedExpandedHostIds !== input.expandedTurnHostIds ||
      collapsedUnfoldedHostIds !== (input.unfoldedTurnHostIds ?? NO_HOSTS) ||
      collapsedAgentMessages !== input.agentMessages
    ) {
      const agentMessages = input.agentMessages;
      collapsed = collapseTurns({
        tail: projection.tail,
        isLatestTurnOpen,
        expandedHostIds: input.expandedTurnHostIds,
        unfoldedHostIds: input.unfoldedTurnHostIds ?? NO_HOSTS,
        getGroupedCalls: (itemId) => projection.groupsByHostId.get(itemId)?.run.calls,
        previousSummaryRowsByHostId:
          collapsed?.summaryRowsByHostId ?? NO_COLLAPSED_TURNS.summaryRowsByHostId,
        spansWakes: agentMessages && ((host) => isFoldedAgentRow(host, agentMessages)),
      });
      collapsedSource = projection.tail;
      collapsedIsLatestTurnOpen = isLatestTurnOpen;
      collapsedExpandedHostIds = input.expandedTurnHostIds;
      collapsedUnfoldedHostIds = input.unfoldedTurnHostIds ?? NO_HOSTS;
      collapsedAgentMessages = input.agentMessages;
    }
    const { tail, ...turns } = collapsed;
    if (turns.nestedItemIds.size === 0) return { ...projection, tail, turns };
    // Opening a turn reveals its raw calls; those rows must not become group hosts again.
    const withoutExpandedRows = (groups: StreamPresentation["groupsByHostId"]) => ({
      size: groups.size - [...turns.nestedItemIds].filter((id) => groups.has(id)).length,
      get: (id: string) => (turns.nestedItemIds.has(id) ? undefined : groups.get(id)),
      has: (id: string) => !turns.nestedItemIds.has(id) && groups.has(id),
    });
    return {
      ...projection,
      tail,
      turns,
      groupsByHostId: withoutExpandedRows(projection.groupsByHostId),
      historyGroupUpdatesByHostId: withoutExpandedRows(projection.historyGroupUpdatesByHostId),
    };
  }

  return (input: PresentationInput): StreamPresentation => {
    const level: ToolCallDetailLevel = input.display === "full" ? "detailed" : "overview";
    const head: StreamItem[] = [];
    const { active, streaming, activeHistoryThought } = resolveThoughtActivity(input);
    const historyChanged = historySource !== input.tail || historyTransform !== input.transform;
    if (historyChanged || historyThought !== activeHistoryThought) {
      const history = finalizeActiveThoughts(input.tail, activeHistoryThought);
      historyRows = projectPluginTimelineItems(history, input.transform).flatMap<StreamItem>(
        (item) => presentRows(item),
      );
      historySource = input.tail;
      historyTransform = input.transform;
      historyThought = activeHistoryThought;
    }
    let live = input.head;
    if (!streaming) live = finalizeActiveThoughts(live);
    for (const item of projectPluginTimelineItems(live, input.transform, input.isTurnActive ? "streaming" : "complete")) {
      const blocks = presentRows(item);
      head.push(...blocks);
    }
    if (
      preparedTail !== historyRows ||
      preparedLevel !== level ||
      preparedAutoExpandReasoning !== input.autoExpandReasoning
    ) {
      preparedHistory = prepareToolCallHistory(level, historyRows, input.autoExpandReasoning);
      historyGroupHosts = preparedHistory
        ? groupedRowHosts(preparedHistory.grouped.tail, preparedHistory.grouped.groupsByHostId)
        : new Map();
      preparedTail = historyRows;
      preparedLevel = level;
      preparedAutoExpandReasoning = input.autoExpandReasoning;
    }
    const projection = projectToolCallDetailLevel({
      level,
      tail: historyRows,
      head,
      preparedHistory,
      isTurnActive: active,
    });
    const result = foldAgentRows(collapse(projection, input), input);
    // Only the trailing retained group can absorb head rows. Reuse the retained
    // index across streaming updates rather than walking the full history again.
    const last = projection.tail.at(-1);
    const liveGroupHosts = groupedRowHosts(
      last ? [last, ...projection.head] : projection.head,
      projection.groupsByHostId,
    );
    const retainedGroupHosts = historyGroupHosts;
    return {
      ...result,
      readingRowReplacements: {
        get(id) {
          const agentGroupHost = result.agentMessages.hostIdByHiddenRowId.get(id);
          if (agentGroupHost) return agentGroupHost;
          if (result.turns.nestedItemIds.has(id)) return undefined;
          const groupHost = liveGroupHosts.get(id) ?? retainedGroupHosts.get(id) ?? id;
          return (
            result.turns.hostIdByHiddenRowId.get(id) ??
            result.turns.hostIdByHiddenRowId.get(groupHost) ??
            (groupHost === id ? undefined : groupHost)
          );
        },
      },
    };
  };
}
