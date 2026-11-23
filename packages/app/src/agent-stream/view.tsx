import { ChatFind, ChatFindExpansion } from "@/agent-stream/chat-find";
import { permissionRequestTitle } from "@/agent-stream/permission-title";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import {
  View,
  Text,
  Pressable,
  Platform,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useMutation } from "@tanstack/react-query";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import X from "lucide-react-native/icons/x";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { openExplorerSidebarView } from "@/workspace-tabs/explorer-sidebar";
import {
  AssistantMessage,
  SpeakMessage,
  UserMessage,
  Notification,
  ToolCall,
  TodoListCard,
  CompactionMarker,
  ProviderSwitchMarker,
  ResumeMarker,
  CacheWarmStretchMarker,
  MessageOuterSpacingProvider,
  type InlinePathTarget,
} from "@/components/message";
import {
  foldWarmUpStretches,
  isWarmPingRow,
  isWarmPingTurnHost,
  sameWarmUpStretches,
  type WarmUpStretches,
} from "@/prompt-cache/warm-up-stretches";
import { useWarmUpTimes } from "@/prompt-cache/use-warm-up-times";
import { PromptCacheMoneyProvider } from "@/prompt-cache/money-stats-context";
import { PlanCard } from "@/components/plan-card";
import {
  getStreamItemMessageId,
  type AgentMessageGroup,
  type AgentRowFold,
  type StreamItem,
} from "@/types/stream";
import type { PendingPermission } from "@/types/shared";
import type { PendingMessageSubmission } from "@/composer/submission/model";
import type { TurnPresentation } from "@/timeline/turn-liveness";
import type {
  AgentCapabilityFlags,
  AgentPermissionAction,
  AgentPermissionResponse,
} from "@getpaseo/protocol/agent-types";
import type { AgentScreenAgent } from "@/hooks/use-agent-screen-state-machine";
import { useSessionStore } from "@/stores/session-store";
import {
  placeServedByLines,
  sameServedByLines,
  type ServedByLine,
} from "@/gateway-session-route/served-by";
import { ServedByAccountLine } from "@/gateway-session-route/served-by-line";
import { useRevealedText } from "@/hooks/use-revealed-text";
import { useFileExplorerActions } from "@/hooks/use-file-explorer-actions";
import { useLoadOlderAgentHistory } from "@/hooks/use-load-older-agent-history";
import { resolveContentMaxWidth, useSettings } from "@/hooks/use-settings";
import {
  useAgentChatDisplay,
  useAgentMessagesDisplay,
} from "@/chat-display/use-agent-chat-display";
import { AgentMessageGroupLine, AgentMessageLine } from "./agent-message-fold/rows";
import {
  toggleAgentMessage,
  toggleAgentMessageGroup,
  useAgentMessageFoldState,
} from "./agent-message-fold/store";
import type { ToastApi } from "@/components/toast-host";
import { isPromptInActiveSegment } from "@/components/rewind/use-rewind-capabilities";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { ToolCallDetailsContent } from "@/components/tool-call-details";
import { QuestionFormCard } from "@/components/question-form-card";
import {
  ToolCallExpansionContext,
  useAgentToolCallExpansion,
  useExpandedToolCallGroups,
} from "@/tool-calls/expansion-context";
import {
  UserMessageExpansionContext,
  useAgentUserMessageExpansion,
} from "@/components/user-message/expansion-context";
import { ToolCallSheetProvider } from "@/components/tool-call-sheet";
import { createStreamPresentation } from "./presentation";
import { isGroupableToolCall } from "@/tool-calls/detail-level/grouping";
import {
  TOOL_CALL_RUN_DETAIL_MAX_HEIGHT,
  ToolCallRunRow,
} from "@/tool-calls/detail-level/overview/view";
import { IndentRail } from "@/components/indent-rail";
import type { LiveTurnInfo } from "./turn-collapse/model";
import { TurnSummaryLine } from "./turn-collapse/summary-line";
import { type AgentStreamRenderModel, buildAgentStreamRenderModel } from "./model";
import { resolveStreamRenderStrategy } from "./strategy-resolver";
import { type StreamSegmentRenderers, type StreamViewportHandle } from "./strategy";
import { renderStreamRow, type RenderStreamItem } from "./stream-row";
import { type NearBottom, useIsNearBottom, useNearBottom } from "./near-bottom";
import { ChatOutlineRail } from "@/agent-stream/chat-outline/rail";
import { useChatOutline } from "@/agent-stream/chat-outline/use-chat-outline";
import { CHAT_COLUMN_RAIL_DATASET, useChatOutlineRail } from "@/chat-rail";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import { returnToTimelineTail } from "./timeline-tail-navigation";
import {
  CompletedTurnFooterRow,
  TurnFooter,
  TURN_FOOTER_BOTTOM_SPACING,
  type AssistantTurnForkHandler,
  type InFlightTurnForkHandler,
  type TurnContentStrategy,
} from "./turn-footer";
import { resolveAssistantForkStrategy } from "./fork-strategy";
import { resolveBottomOverlayTailInset } from "./bottom-overlay-inset";
import { layoutStream, type StreamLayoutItem } from "./layout";
import {
  type BottomAnchorLocalRequest,
  type BottomAnchorRouteRequest,
} from "./bottom-anchor-controller";
import { createAssistantImageOccurrenceKey } from "@/assistant-image/acquisition-cache";
import { MarkdownOccurrenceContext } from "@/components/markdown/occurrence-context";
import { AssistantSelectionCopySurface } from "@/assistant-selection-copy/surface";
import { useSideQuestionPane } from "@/side-questions/pane-context";
import { AssistantFileLinkResolverProvider, createInlinePathOpener } from "@/assistant-file-links";
import { useOpenOutsideWorkspaceFolder } from "@/workspace/open-in-file-manager/outside-folder";
import { showWorkspaceInFiles } from "@/file-explorer/folders/view-store";
import {
  createWorkspaceFileTabTarget,
  type WorkspaceFileLocation,
  type OpenFileDisposition,
  type WorkspaceFileOpenRequest,
} from "@/workspace/file-open";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";
import { useHostFeature } from "@/runtime/host-features";
import { useStableEvent } from "@/hooks/use-stable-event";
import { isWeb } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import { recordRenderProfileReasons } from "@/utils/render-profiler";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { generateDraftId } from "@/stores/draft-keys";
import {
  buildDraftWorkspaceAttachmentScopeKey,
  useWorkspaceAttachmentsStore,
} from "@/attachments/workspace-attachments-store";
import type { WorkspaceComposerAttachment } from "@/attachments/types";
import type { WorkspaceDraftTabSetup, WorkspaceTabTarget } from "@/workspace-tabs/model";
import { toErrorMessage } from "@/utils/error-messages";
import { useWorkspaceDraftSubmissionStore } from "@/stores/workspace-draft-submission-store";
import { useWorkspaceLoopbackOpener } from "@/hooks/use-workspace-loopback-opener";
import { useStreamHistoryWindow } from "./use-stream-history-window";
import { PluginTimelineItemView, useInstalledTimelineTransform } from "@/plugins/timeline";
import { PluginChatFooterItems, useInsidePluginChatFooter } from "@/plugins/chat-footer-items";
import { useInstalledPlugins } from "@/plugins/registry";
import { RateLimitCooldownBanner } from "@/rate-limit-cooldown/rate-limit-cooldown-banner";
import {
  ClosedPermissionBanner,
  useClosedPermission,
} from "@/prompt-cache/closed-permission-banner";

function renderLiveAuxiliaryNode(input: {
  pendingPermissions: ReactNode;
  turnFooter: ReactNode;
  rateLimitCooldown?: ReactNode;
  closedPermission?: ReactNode;
  bottomOverlayInset: number;
}): ReactNode {
  if (
    !input.pendingPermissions &&
    !input.turnFooter &&
    !input.rateLimitCooldown &&
    !input.closedPermission &&
    input.bottomOverlayInset === 0
  ) {
    return null;
  }
  return (
    <>
      {input.turnFooter}
      {input.rateLimitCooldown ? (
        <View style={stylesheet.contentWrapper}>
          <View style={stylesheet.listHeaderContent}>{input.rateLimitCooldown}</View>
        </View>
      ) : null}
      {input.closedPermission ? (
        <View style={stylesheet.contentWrapper}>
          <View style={stylesheet.listHeaderContent}>{input.closedPermission}</View>
        </View>
      ) : null}
      {input.pendingPermissions ? (
        <View style={stylesheet.contentWrapper}>
          <View style={stylesheet.listHeaderContent}>{input.pendingPermissions}</View>
        </View>
      ) : null}
      {input.bottomOverlayInset > 0 ? (
        <BottomOverlayInset height={input.bottomOverlayInset} />
      ) : null}
    </>
  );
}

function BottomOverlayInset({ height }: { height: number }) {
  const style = useMemo(() => ({ height }), [height]);
  return <View style={style} />;
}

function renderPendingPermissionsNode(input: {
  pendingPermissions: PendingPermission[];
  client: DaemonClient | null;
  readOnly?: boolean;
}): ReactNode {
  if (input.pendingPermissions.length === 0) {
    return null;
  }
  return (
    <View style={stylesheet.permissionsContainer}>
      {input.pendingPermissions.map((permission) => (
        <PermissionRequestCard
          key={permission.key}
          permission={permission}
          client={input.client}
          readOnly={input.readOnly === true}
        />
      ))}
    </View>
  );
}

/**
 * Where a row sits in an opened turn: its summary line's row, a row inside the turn, or the
 * turn's last row. The rail runs through the gaps between them so the turn reads as one block.
 */
type TurnIndent = "none" | "openedHost" | "nested" | "lastNested";

function agentFoldOf(item: StreamItem | null | undefined): AgentRowFold | undefined {
  return item?.kind === "user_message" || item?.kind === "tool_call" ? item.agentFold : undefined;
}

function renderStreamItemWithTurnFooter(input: {
  content: ReactNode;
  layoutItem: StreamLayoutItem;
  turnIndent: TurnIndent;
  strategy: TurnContentStrategy;
  supportsTimelineCursor: boolean;
  supportsNativeFork?: boolean;
  serverId?: string;
  client?: DaemonClient | null;
  onForkAssistantTurn?: AssistantTurnForkHandler;
  /** Below the row and its turn footer: the warm-ups that followed it. */
  after?: ReactNode;
}): ReactNode {
  if (!input.content) {
    return null;
  }

  const footerHost = input.layoutItem.completedFooter;
  const footer = footerHost ? (
    <CompletedTurnFooterRow
      strategy={input.strategy}
      items={footerHost.items}
      timing={footerHost.timing}
      startIndex={footerHost.startIndex}
      turnMetrics={footerHost.turnMetrics}
      supportsTimelineCursor={input.supportsTimelineCursor}
      supportsNativeFork={input.supportsNativeFork}
      serverId={input.serverId}
      client={input.client}
      onForkAssistantTurn={input.onForkAssistantTurn}
    />
  ) : null;
  const content = (
    <StreamItemWrapper gapBelow={input.layoutItem.gapBelow} turnIndent={input.turnIndent}>
      {input.content}
    </StreamItemWrapper>
  );

  if (input.layoutItem.frameOrder === "footer-then-content") {
    return (
      <>
        {input.after}
        {footer}
        {content}
      </>
    );
  }

  return (
    <>
      {content}
      {footer}
      {input.after}
    </>
  );
}

function renderListEmptyComponent(input: {
  renderModel: AgentStreamRenderModel;
  emptyStateStyle: StyleProp<ViewStyle>;
  emptyText: string;
}): ReactNode {
  if (
    input.renderModel.boundary.hasVirtualizedHistory ||
    input.renderModel.boundary.hasMountedHistory ||
    input.renderModel.boundary.hasLiveHead ||
    input.renderModel.auxiliary.pendingPermissions ||
    input.renderModel.auxiliary.turnFooter
  ) {
    return null;
  }

  return (
    <View style={input.emptyStateStyle}>
      <Text style={stylesheet.emptyStateText}>{input.emptyText}</Text>
    </View>
  );
}

export interface AgentStreamViewHandle {
  scrollToBottom(reason?: BottomAnchorLocalRequest["reason"]): void;
  scrollToItem(itemId: string): void;
  prepareForViewportChange(): void;
}

export interface AgentStreamViewProps {
  agentId: string;
  serverId?: string;
  context: AgentScreenAgent;
  streamItems: StreamItem[];
  streamHead?: StreamItem[];
  pendingPermissions: Map<string, PendingPermission>;
  pendingMessageSubmissions?: readonly PendingMessageSubmission[];
  turnPresentation: TurnPresentation;
  routeBottomAnchorRequest?: BottomAnchorRouteRequest | null;
  isAuthoritativeHistoryReady?: boolean;
  isInitialHistoryLoading?: boolean;
  revealInitialHistory?: boolean;
  /** When supplied, the host pane owns the full-pane initial-fill loading overlay. */
  onInitialHistoryVisibilityChange?: (visible: boolean) => void;
  /** Tail space required by a transparent overlay rendered at the bottom edge. */
  bottomOverlayTailClearance?: number;
  /** Bottom offset required for controls floating above that overlay. */
  bottomOverlayControlClearance?: number;
  toast?: ToastApi | null;
  onOpenWorkspaceFile?: (request: WorkspaceFileOpenRequest) => void;
  /** Returns whether the URL was taken; false falls through to the fallbacks below. */
  onOpenUrlInBrowserTab?: (url: string) => boolean;
  readOnly?: boolean;
  historyPagination?: {
    hasOlder: boolean;
    isLoadingOlder: boolean;
    progressKey: string | null;
    onLoadOlder: () => boolean | Promise<boolean>;
  };
}

const AGENT_CAPABILITY_FLAG_KEYS: (keyof AgentCapabilityFlags)[] = [
  "supportsStreaming",
  "supportsSessionPersistence",
  "supportsDynamicModes",
  "supportsMcpServers",
  "supportsReasoningStream",
  "supportsToolInvocations",
  "supportsRewindConversation",
  "supportsRewindFiles",
  "supportsRewindBoth",
  "supportsActiveTurnSteering",
];

const EMPTY_STREAM_HEAD: StreamItem[] = [];

function useRetainedValue<T>(value: T, active: boolean): T {
  const retainedRef = useRef(value);
  if (active) {
    retainedRef.current = value;
  }
  return active ? value : retainedRef.current;
}
const EMPTY_PENDING_MESSAGE_SUBMISSIONS: readonly PendingMessageSubmission[] = [];

function buildChatHistoryAttachment(input: {
  draftId: string;
  serverId: string;
  agentId: string;
  payload: Awaited<ReturnType<DaemonClient["buildAgentForkContext"]>>;
  missingAttachmentMessage: string;
}): WorkspaceComposerAttachment {
  if (!input.payload.attachment) {
    throw new Error(input.missingAttachmentMessage);
  }
  return {
    kind: "chat_history",
    id: `chat_history:${input.draftId}`,
    attachment: input.payload.attachment,
    source: {
      serverId: input.serverId,
      agentId: input.agentId,
      boundaryMessageId: input.payload.boundaryMessageId,
      boundaryCursor: input.payload.boundaryCursor,
      itemCount: input.payload.itemCount,
    },
  };
}

function buildForkDraftSetup(agent: AgentScreenAgent): WorkspaceDraftTabSetup | undefined {
  if (!agent.provider) {
    return undefined;
  }

  const featureValues: Record<string, unknown> = {};
  for (const feature of agent.features ?? []) {
    featureValues[feature.id] = feature.value;
  }

  return {
    provider: agent.provider,
    cwd: agent.cwd,
    modeId: agent.currentModeId ?? agent.runtimeInfo?.modeId ?? null,
    model: agent.model ?? agent.runtimeInfo?.model ?? null,
    thinkingOptionId: agent.thinkingOptionId ?? agent.runtimeInfo?.thinkingOptionId ?? null,
    featureValues,
  };
}

function buildForkDraftTabTarget(
  setup: WorkspaceDraftTabSetup | undefined,
  draftId: string,
): WorkspaceTabTarget {
  return setup ? { kind: "draft", draftId, setup } : { kind: "draft", draftId };
}

// oxlint-disable-next-line complexity -- fork strategy matrix (native/context × tab/workspace)
async function runAssistantTurnFork(input: {
  target: "tab" | "workspace" | "native-tab";
  boundary: {
    boundaryCursor?: { epoch: string; seq: number };
    boundaryMessageId?: string;
  };
  client: DaemonClient;
  agentId: string;
  resolvedServerId: string;
  context: AgentScreenAgent;
  supportsNativeFork: boolean;
  supportsAgentForkContext: boolean;
  router: ReturnType<typeof useRouter>;
  toast: ToastApi | null | undefined;
  t: ReturnType<typeof useTranslation>["t"];
}): Promise<void> {
  const {
    target,
    boundary,
    client,
    agentId,
    resolvedServerId,
    context,
    supportsNativeFork,
    supportsAgentForkContext,
    router,
    toast,
    t,
  } = input;

  try {
    // Experimental: Claude SDK native fork only when the user explicitly picks it.
    // Default "Fork in a new tab" keeps the reliable chat-history draft path.
    if (resolveAssistantForkStrategy(target) === "native") {
      if (!supportsNativeFork) {
        toast?.error(t("message.actions.forkUnavailable"));
        return;
      }
      const workspaceId = context.workspaceId;
      if (!workspaceId) {
        throw new Error(t("message.actions.forkMissingWorkspace"));
      }
      const payload = await client.nativeForkAgent(agentId, {
        ...boundary,
        target: "tab",
      });
      if (!payload.accepted || payload.error || !payload.agentId) {
        throw new Error(payload.error || t("message.actions.forkFailed"));
      }
      navigateToAgent({
        serverId: resolvedServerId,
        agentId: payload.agentId,
      });
      return;
    }

    if (!supportsAgentForkContext) {
      toast?.error(t("message.actions.forkUnavailable"));
      return;
    }

    const draftSetup = buildForkDraftSetup(context);
    const prepareForkDraft = async () => {
      const draftId = generateDraftId();
      const payload = await client.buildAgentForkContext(agentId, boundary);
      const attachment = buildChatHistoryAttachment({
        draftId,
        serverId: resolvedServerId,
        agentId,
        payload,
        missingAttachmentMessage: t("message.actions.forkFailed"),
      });
      useWorkspaceAttachmentsStore.getState().setWorkspaceAttachments({
        scopeKey: buildDraftWorkspaceAttachmentScopeKey(draftId),
        attachments: [attachment],
      });
      return draftId;
    };

    if (target === "tab") {
      const workspaceId = context.workspaceId;
      if (!workspaceId) {
        throw new Error(t("message.actions.forkMissingWorkspace"));
      }
      const draftId = await prepareForkDraft();
      navigateToWorkspace({
        serverId: resolvedServerId,
        workspaceId,
        target: buildForkDraftTabTarget(draftSetup, draftId),
      });
      return;
    }

    const draftId = await prepareForkDraft();
    const sourceDirectory =
      context.projectPlacement?.checkout?.cwd?.trim() || context.cwd.trim() || undefined;
    if (draftSetup) {
      useWorkspaceDraftSubmissionStore.getState().setDraftSetup({
        draftId,
        setup: draftSetup,
        sourceDirectory,
      });
    }
    router.push(
      buildNewWorkspaceRoute({
        serverId: resolvedServerId,
        sourceDirectory,
        displayName: context.projectPlacement?.projectName,
        projectId: context.projectPlacement?.projectKey,
        draftId,
      }),
    );
  } catch (error) {
    toast?.error(toErrorMessage(error) || t("message.actions.forkFailed"));
  }
}

function resolveSupportsNativeFork(input: {
  readOnly: boolean;
  agentNativeForkFeature: boolean;
  supportsNativeForkCapability: boolean | undefined;
}): boolean {
  return (
    !input.readOnly && input.agentNativeForkFeature && input.supportsNativeForkCapability === true
  );
}

/**
 * Owns the reader's turn disclosure. `expandedTurnHostIds` holds the turns the reader opened.
 * `unfoldedTurnHostIds` holds turns that ended while the reader had a tool call or group open
 * inside them: they stay as they ran, since folding would move the rows being read. Scroll
 * position never keeps a finished turn open; the reading anchor absorbs the fold.
 */
function useTurnCollapseControl(input: {
  agentId: string;
  toolCallExpansion: ReturnType<typeof useAgentToolCallExpansion>;
}) {
  const [expandedTurnHostIds, setExpandedTurnHostIds] = useState<ReadonlySet<string>>(new Set());
  const [unfoldedTurnHostIds, setUnfoldedTurnHostIds] = useState<ReadonlySet<string>>(new Set());
  const [trackedAgentId, setTrackedAgentId] = useState(input.agentId);
  const [trackedLiveTurn, setTrackedLiveTurn] = useState<LiveTurnInfo | null>(null);

  const syncLiveTurn = useCallback(
    (nextLiveTurn: LiveTurnInfo | null) => {
      if (trackedAgentId !== input.agentId) {
        setTrackedAgentId(input.agentId);
        setTrackedLiveTurn(nextLiveTurn);
        if (expandedTurnHostIds.size > 0) setExpandedTurnHostIds(new Set());
        if (unfoldedTurnHostIds.size > 0) setUnfoldedTurnHostIds(new Set());
        return;
      }
      if (trackedLiveTurn?.hostId !== nextLiveTurn?.hostId) {
        if (
          trackedLiveTurn &&
          !unfoldedTurnHostIds.has(trackedLiveTurn.hostId) &&
          input.toolCallExpansion.hasOpenDisclosure(trackedLiveTurn.callIds)
        ) {
          setUnfoldedTurnHostIds(new Set(unfoldedTurnHostIds).add(trackedLiveTurn.hostId));
        }
        setTrackedLiveTurn(nextLiveTurn);
        return;
      }
      if (
        trackedLiveTurn &&
        nextLiveTurn &&
        trackedLiveTurn.callIds.length !== nextLiveTurn.callIds.length
      ) {
        setTrackedLiveTurn(nextLiveTurn);
      }
    },
    [
      expandedTurnHostIds,
      input.agentId,
      input.toolCallExpansion,
      trackedAgentId,
      trackedLiveTurn,
      unfoldedTurnHostIds,
    ],
  );

  const setTurnExpanded = useCallback((hostId: string, expanded: boolean) => {
    setExpandedTurnHostIds((previous) => {
      if (previous.has(hostId) === expanded) return previous;
      const next = new Set(previous);
      if (expanded) next.add(hostId);
      else next.delete(hostId);
      return next;
    });
  }, []);

  return { expandedTurnHostIds, unfoldedTurnHostIds, syncLiveTurn, setTurnExpanded };
}

// Keep entry/exit animations off on Android due to RN dispatchDraw crashes
// tracked in react-native-reanimated#8422.
const shouldDisableEntryExitAnimations = Platform.OS === "android";
const scrollIndicatorFadeIn = shouldDisableEntryExitAnimations ? undefined : FadeIn.duration(200);
const scrollIndicatorFadeOut = shouldDisableEntryExitAnimations ? undefined : FadeOut.duration(200);

function ScrollToBottomButton({
  nearBottom,
  isTimelineDetached,
  bottomOffset,
  onPress,
}: {
  nearBottom: NearBottom;
  isTimelineDetached: boolean;
  bottomOffset: number;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  const isNearBottom = useIsNearBottom(nearBottom);
  const containerStyle = useMemo(
    () => [stylesheet.scrollToBottomContainer, { bottom: bottomOffset }],
    [bottomOffset],
  );
  if (isNearBottom && !isTimelineDetached) return null;
  return (
    <View style={containerStyle} dataSet={CHAT_COLUMN_RAIL_DATASET} pointerEvents="box-none">
      <Animated.View entering={scrollIndicatorFadeIn} exiting={scrollIndicatorFadeOut}>
        <Pressable
          style={stylesheet.scrollToBottomButton}
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={t("agentStream.scrollToBottom")}
          testID="scroll-to-bottom-button"
        >
          <ChevronDown size={24} color={stylesheet.scrollToBottomIcon.color} />
        </Pressable>
      </Animated.View>
    </View>
  );
}

/** Keeps the previous lines while they are unchanged, so streaming never revises a prompt row. */
function useStableServedByLines(
  next: ReadonlyMap<string, ServedByLine>,
): ReadonlyMap<string, ServedByLine> {
  const previous = useRef(next);
  if (!sameServedByLines(previous.current, next)) previous.current = next;
  return previous.current;
}

/** Keeps the previous fold while it is unchanged, so rows revise only when a count moves. */
function useStableWarmUpStretches(next: WarmUpStretches): WarmUpStretches {
  const previous = useRef(next);
  if (!sameWarmUpStretches(previous.current, next)) previous.current = next;
  return previous.current;
}

const AgentStreamViewComponent = forwardRef<AgentStreamViewHandle, AgentStreamViewProps>(
  // oxlint-disable-next-line complexity -- stream view orchestration surface
  function AgentStreamView(
    {
      agentId,
      serverId,
      context,
      streamItems,
      streamHead: providedStreamHead,
      pendingPermissions,
      pendingMessageSubmissions = EMPTY_PENDING_MESSAGE_SUBMISSIONS,
      turnPresentation,
      routeBottomAnchorRequest = null,
      isAuthoritativeHistoryReady = true,
      isInitialHistoryLoading,
      revealInitialHistory,
      onInitialHistoryVisibilityChange,
      bottomOverlayTailClearance = 0,
      bottomOverlayControlClearance,
      toast,
      onOpenWorkspaceFile,
      onOpenUrlInBrowserTab,
      readOnly = false,
      historyPagination,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const router = useRouter();
    const autoExpandReasoning = useSettings((settings) => settings.autoExpandReasoning);
    const chatDisplay = useAgentChatDisplay(serverId, agentId).effective;
    const agentMessagesDisplay = useAgentMessagesDisplay(
      serverId ?? context.serverId,
      agentId,
    ).effective;
    const agentMessageFoldState = useAgentMessageFoldState(
      serverId ?? context.serverId ?? "",
      agentId,
    );
    const agentMessages = useMemo(
      () => ({ display: agentMessagesDisplay, state: agentMessageFoldState }),
      [agentMessagesDisplay, agentMessageFoldState],
    );
    const contentMaxWidth = useSettings(resolveContentMaxWidth);
    const viewportRef = useRef<StreamViewportHandle | null>(null);
    const pendingClientMessageIds = useMemo(
      () => new Set(pendingMessageSubmissions.map((submission) => submission.clientMessageId)),
      [pendingMessageSubmissions],
    );
    const isMobile = useIsCompactFormFactor();
    const streamRenderStrategy = useMemo(
      () =>
        resolveStreamRenderStrategy({
          platform: Platform.OS,
          isMobileBreakpoint: isMobile,
        }),
      [isMobile],
    );
    const nearBottom = useNearBottom(agentId);
    const [expandedInlineToolCallIds, setExpandedInlineToolCallIds] = useState<Set<string>>(
      new Set(),
    );
    const toolCallExpansion = useAgentToolCallExpansion(agentId);
    const userMessageExpansion = useAgentUserMessageExpansion(agentId);
    const expandedToolCallGroups = useExpandedToolCallGroups(toolCallExpansion);
    // Get serverId (fallback to agent's serverId if not provided)
    const resolvedServerId = serverId ?? context.serverId ?? "";
    const inSideQuestionPane = useSideQuestionPane() !== null;
    const transformTimelineItem = useInstalledTimelineTransform(resolvedServerId);
    const client = useSessionStore((state) => state.sessions[resolvedServerId]?.client ?? null);
    const sessionStreamHead = useSessionStore((state) =>
      state.sessions[resolvedServerId]?.agentStreamHead?.get(agentId),
    );
    const streamHead = providedStreamHead ?? sessionStreamHead;
    const supportsAgentForkContext = useSessionStore(
      (state) =>
        !readOnly &&
        state.sessions[resolvedServerId]?.serverInfo?.features?.agentForkContext === true,
    );
    const supportsAgentForkContextCursor = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.serverInfo?.features?.agentForkContextCursor === true,
    );
    const timelineEpoch = useSessionStore(
      (state) => state.sessions[resolvedServerId]?.agentTimelineCursor.get(agentId)?.epoch ?? null,
    );
    const timelineRewindSeq = useSessionStore((state) => {
      const rewind = state.sessions[resolvedServerId]?.agentTimelineLatestRewind.get(agentId);
      return rewind && rewind.epoch === timelineEpoch ? rewind.seq : null;
    });
    const isTimelineDetached = useSessionStore(
      (state) => state.sessions[resolvedServerId]?.agentTimelineHasNewer.get(agentId) === true,
    );
    const supportsAgentNativeForkFeature = useHostFeature(resolvedServerId, "agentNativeFork");
    const supportsNativeFork = resolveSupportsNativeFork({
      readOnly,
      agentNativeForkFeature: supportsAgentNativeForkFeature,
      supportsNativeForkCapability: context.capabilities?.supportsNativeFork,
    });

    const workspaceRoot = context.cwd?.trim() || "";
    const handleLocalhostUrlPress = useWorkspaceLoopbackOpener({
      serverId: resolvedServerId,
      openInBrowserTab: onOpenUrlInBrowserTab,
    });
    const { revealDirectory } = useFileExplorerActions({
      serverId: resolvedServerId,
      workspaceId: context.workspaceId,
      workspaceRoot,
    });
    const agentHistoryPagination = useLoadOlderAgentHistory({
      serverId: resolvedServerId,
      agentId,
      toast,
    });
    const {
      isLoadingOlder: remoteIsLoadingOlder,
      hasOlder: remoteHasOlder,
      progressKey: remoteProgressKey,
      loadOlder: loadRemoteOlder,
    } = historyPagination
      ? {
          isLoadingOlder: historyPagination.isLoadingOlder,
          hasOlder: historyPagination.hasOlder,
          progressKey: historyPagination.progressKey,
          loadOlder: historyPagination.onLoadOlder,
        }
      : agentHistoryPagination;

    const isActive = useRetainedPanelActive();
    const openInlineFile = useStableEvent(
      (location: WorkspaceFileLocation, disposition: OpenFileDisposition) => {
        if (onOpenWorkspaceFile) {
          onOpenWorkspaceFile({ location, disposition });
        } else if (context.workspaceId) {
          navigateToWorkspace({
            serverId: resolvedServerId,
            workspaceId: context.workspaceId,
            target: createWorkspaceFileTabTarget(location),
          });
        }
      },
    );
    const openInlineDirectory = useStableEvent((directoryPath: string) => {
      showWorkspaceInFiles(resolvedServerId, context.workspaceId);
      void revealDirectory(directoryPath);
      openExplorerSidebarView({
        isCompact: isMobile,
        workspaceKey: buildWorkspaceTabPersistenceKey({
          serverId: resolvedServerId,
          workspaceId: context.workspaceId ?? "",
        }),
        view: "files",
      });
    });
    const openInlineOutsideDirectory = useOpenOutsideWorkspaceFolder(
      resolvedServerId,
      context.workspaceId,
    );
    const inlinePathOpener = useMemo(
      () =>
        createInlinePathOpener({
          workspaceRoot,
          resolveRelativeFiles: true,
          client,
          openFile: openInlineFile,
          openDirectory: openInlineDirectory,
          openOutsideDirectory: openInlineOutsideDirectory,
        }),
      [workspaceRoot, client, openInlineFile, openInlineDirectory, openInlineOutsideDirectory],
    );
    useEffect(() => {
      if (!isActive) inlinePathOpener.cancel();
      return () => inlinePathOpener.cancel();
    }, [inlinePathOpener, isActive]);
    const handleInlinePathPress = useStableEvent(
      (target: InlinePathTarget, disposition: OpenFileDisposition) => {
        if (isActive) void inlinePathOpener.open(target, disposition);
      },
    );

    const handleToolCallOpenFile = useStableEvent((filePath: string) => {
      handleInlinePathPress({ raw: filePath, path: filePath }, "preferred");
    });

    const handleForkAssistantTurn: AssistantTurnForkHandler = useStableEvent(
      async ({ target, boundary }) => {
        if (!client) {
          toast?.error(t("workspace.terminal.hostDisconnected"));
          return;
        }
        await runAssistantTurnFork({
          target,
          boundary,
          client,
          agentId,
          resolvedServerId,
          context,
          supportsNativeFork,
          supportsAgentForkContext,
          router,
          toast,
          t,
        });
      },
    );

    // The in-flight turn forks with no boundary at all: `selectForkContextRows`
    // projects the whole timeline when neither boundary field is given, so the
    // fork carries everything up to now, including the response still streaming
    // in front of the user.
    const handleForkInFlightTurn: InFlightTurnForkHandler = useStableEvent(async (target) => {
      if (!client) {
        toast?.error(t("workspace.terminal.hostDisconnected"));
        return;
      }
      await runAssistantTurnFork({
        target,
        boundary: {},
        client,
        agentId,
        resolvedServerId,
        context,
        supportsNativeFork,
        supportsAgentForkContext,
        router,
        toast,
        t,
      });
    });

    // Freeze stream presentation while this tab slot is hidden to prevent offscreen
    // cell-window and turn-lifecycle renders from background agents.
    // When isActive flips back to true, the context change triggers a re-render and
    // the component reads the current (fresh) streamItems/streamHead from props.
    const effectiveStreamItems = useRetainedValue(streamItems, isActive);
    const effectiveStreamHead = useRetainedValue(streamHead, isActive);
    const effectiveTurnPresentation = useRetainedValue(turnPresentation, isActive);
    const isTurnActive = effectiveTurnPresentation.isActive;
    const turnCollapse = useTurnCollapseControl({
      agentId,
      toolCallExpansion,
    });
    const { expandedTurnHostIds, unfoldedTurnHostIds } = turnCollapse;
    const presentStream = useMemo(() => createStreamPresentation(), []);
    const presentation = useMemo(
      () =>
        presentStream({
          tail: effectiveStreamItems,
          head: effectiveStreamHead ?? EMPTY_STREAM_HEAD,
          transform: transformTimelineItem,
          display: chatDisplay,
          autoExpandReasoning,
          expandedTurnHostIds,
          unfoldedTurnHostIds,
          isTurnActive,
          activeTurnId: effectiveTurnPresentation.turnId,
          agentMessages,
        }),
      [
        agentMessages,
        presentStream,
        effectiveStreamItems,
        effectiveStreamHead,
        transformTimelineItem,
        chatDisplay,
        autoExpandReasoning,
        expandedTurnHostIds,
        unfoldedTurnHostIds,
        isTurnActive,
        effectiveTurnPresentation.turnId,
      ],
    );
    turnCollapse.syncLiveTurn(presentation.turns.liveTurn);
    const {
      start: historyWindowStart,
      hasLocalHistory,
      revealLoadedHistory,
      loadOlder,
    } = useStreamHistoryWindow({
      items: presentation.tail,
      loadRemoteOlder,
      remoteHasOlder,
      isLoadingRemoteOlder: remoteIsLoadingOlder,
    });
    const isLoadingOlder = remoteIsLoadingOlder;
    const hasOlder = hasLocalHistory || remoteHasOlder;
    const progressKey = `${remoteProgressKey ?? "local"}:${historyWindowStart}`;

    const baseRenderModel = useMemo(() => {
      return buildAgentStreamRenderModel({
        isTurnActive,
        activeTurnStartedAt: effectiveTurnPresentation.startedAt,
        tail: presentation.tail,
        head: presentation.head,
        platform: isWeb ? "web" : "native",
        isMobileBreakpoint: isMobile,
        historyStart: historyWindowStart,
      });
    }, [
      isMobile,
      isTurnActive,
      presentation.head,
      presentation.tail,
      effectiveTurnPresentation.startedAt,
      historyWindowStart,
    ]);
    const streamLayout = useMemo(
      () =>
        layoutStream({
          strategy: streamRenderStrategy,
          isTurnActive,
          history: baseRenderModel.history,
          liveHead: baseRenderModel.segments.liveHead,
          timingByItemId: baseRenderModel.turnTiming.byItemId,
        }),
      [
        baseRenderModel.history,
        baseRenderModel.segments.liveHead,
        baseRenderModel.turnTiming.byItemId,
        isTurnActive,
        streamRenderStrategy,
      ],
    );
    const warmUpTimes = useWarmUpTimes(resolvedServerId, agentId);
    const warmUpStretches = useStableWarmUpStretches(
      useMemo(
        () =>
          foldWarmUpStretches({
            rows: [...presentation.tail.slice(historyWindowStart), ...presentation.head],
            warmUpTimes,
            hasNewerRows: isTimelineDetached,
          }),
        [presentation.tail, presentation.head, historyWindowStart, warmUpTimes, isTimelineDetached],
      ),
    );
    const gatewayAccounts = useSessionStore((state) => {
      const session = state.sessions[resolvedServerId];
      return (session?.agents?.get(agentId) ?? session?.agentDetails?.get(agentId))
        ?.gatewayAccounts;
    });
    const servedByLines = useStableServedByLines(
      useMemo(
        () =>
          placeServedByLines(
            [...presentation.tail.slice(historyWindowStart), ...presentation.head],
            gatewayAccounts,
          ),
        [presentation.tail, presentation.head, historyWindowStart, gatewayAccounts],
      ),
    );
    // Stable, like getWarmUpStretch: a prompt row redraws through the row revisions below.
    const getServedByLine = useStableEvent((itemId: string) => servedByLines.get(itemId));
    // The latest finished turn's footer sits outside the rows, so its warm-ups go below it there.
    const footerWarmUpHostId = isTurnActive ? undefined : streamLayout.auxiliaryTurnFooter?.itemId;
    const footerWarmUps = footerWarmUpHostId ? warmUpStretches.get(footerWarmUpHostId) : undefined;
    const getWarmUpStretch = useStableEvent((itemId: string) =>
      itemId === footerWarmUpHostId ? undefined : warmUpStretches.get(itemId),
    );
    const handleTimelineHistoryLoadError = useCallback(() => {
      toast?.error(t("agentStream.historyLoadFailed"));
    }, [t, toast]);
    // Chat find and the chat outline address messages, and an assistant message is a
    // group of block rows, so these hold message ids and never row ids. Only the head
    // changes per streamed delta, so the history set is keyed on mounted history alone.
    const mountedHistoryMessageIds = useMemo(
      () => new Set(baseRenderModel.history.map(getStreamItemMessageId)),
      [baseRenderModel.history],
    );
    const mountedMessageIds = useMemo(() => {
      const liveHeadMessageIds = new Set(
        baseRenderModel.segments.liveHead.map(getStreamItemMessageId),
      );
      return {
        has: (messageId: string) =>
          mountedHistoryMessageIds.has(messageId) || liveHeadMessageIds.has(messageId),
      };
    }, [baseRenderModel.segments.liveHead, mountedHistoryMessageIds]);
    const outlineRail = useChatOutlineRail();
    const outlineInset = outlineRail.inset;
    const chatOutline = useChatOutline({
      agentId,
      serverId: resolvedServerId,
      timelineEpoch,
      tail: effectiveStreamItems,
      head: effectiveStreamHead,
      enabled: outlineRail.enabled,
      viewportRef,
      onJumpError: handleTimelineHistoryLoadError,
      mountedHistoryMessageIds,
      revealLoadedMessage: revealLoadedHistory,
    });

    useImperativeHandle(
      ref,
      () => ({
        scrollToBottom(reason = "jump-to-bottom") {
          viewportRef.current?.scrollToBottom(reason);
        },
        scrollToItem(itemId: string) {
          viewportRef.current?.scrollToItem(itemId);
        },
        prepareForViewportChange() {
          viewportRef.current?.prepareForViewportChange();
        },
      }),
      [],
    );

    const scrollToBottom = useCallback(() => {
      if (!isTimelineDetached) {
        viewportRef.current?.scrollToBottom("jump-to-bottom");
        return;
      }
      void returnToTimelineTail({
        fetchTail: () =>
          getHostRuntimeStore().fetchAgentTimeline(resolvedServerId, agentId, {
            ...planTimelineTailFetch(),
          }),
        scrollToBottom: () => viewportRef.current?.scrollToBottom("jump-to-bottom"),
        onError: handleTimelineHistoryLoadError,
      });
    }, [agentId, handleTimelineHistoryLoadError, isTimelineDetached, resolvedServerId]);

    const setInlineDetailsExpanded = useCallback(
      (itemId: string, expanded: boolean) => {
        if (!streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion()) {
          return;
        }
        setExpandedInlineToolCallIds((previous) => {
          const next = new Set(previous);
          if (expanded) {
            next.add(itemId);
          } else {
            next.delete(itemId);
          }
          return next;
        });
      },
      [streamRenderStrategy],
    );

    // The summary line holds its row around this; chat find opens a turn without a hold.
    const { setTurnExpanded } = turnCollapse;
    // Chat find reveals a match inside a collapsed turn by opening the turn first.
    const revealLoadedMessage = useStableEvent((messageId: string): boolean => {
      const groupHostId = presentation.agentMessages.hostIdByFoldedMessageId.get(messageId);
      if (groupHostId) {
        toggleAgentMessageGroup({
          serverId: resolvedServerId,
          agentId,
          hostId: groupHostId,
        });
        return true;
      }
      const hostId = presentation.turns.hostIdByFoldedMessageId.get(messageId);
      if (hostId && !expandedTurnHostIds.has(hostId)) {
        setTurnExpanded(hostId, true);
        return true;
      }
      return revealLoadedHistory(messageId);
    });
    // Read through a stable event so a collapse rerun does not change the renderer identity;
    // nested rows are revised through `historyRowRevision`.
    const getTurnIndent = useStableEvent((layoutItem: StreamLayoutItem): TurnIndent => {
      const agentFold = agentFoldOf(layoutItem.item);
      if (agentFold?.nested) {
        return agentFoldOf(layoutItem.belowItem)?.nested ? "nested" : "lastNested";
      }
      if (agentFold?.group?.expanded) return "openedHost";
      const { nestedItemIds } = presentation.turns;
      const { item } = layoutItem;
      if (nestedItemIds.has(item.id)) {
        const below = layoutItem.belowItem;
        return below && nestedItemIds.has(below.id) ? "nested" : "lastNested";
      }
      return item.kind === "turn_summary" && item.expanded ? "openedHost" : "none";
    });

    const setToolCallGroupExpanded = toolCallExpansion.setGroupExpanded;

    const activeSegmentStartSeq = useSessionStore(
      (state) =>
        state.sessions[resolvedServerId]?.agentTimelineCursor.get(agentId)?.activeSegmentStartSeq ??
        0,
    );

    const toggleAgentMessageRow = useCallback(
      (id: string) => toggleAgentMessage({ serverId: resolvedServerId, agentId, id }),
      [agentId, resolvedServerId],
    );
    const toggleAgentGroup = useCallback(
      (hostId: string) => {
        viewportRef.current?.holdReadingPosition();
        toggleAgentMessageGroup({ serverId: resolvedServerId, agentId, hostId });
      },
      [agentId, resolvedServerId],
    );
    const renderAgentGroupLine = useCallback(
      (group: AgentMessageGroup | undefined, ownRow: ReactNode) => {
        if (!group) return ownRow;
        const line = (
          <AgentMessageGroupLine
            group={group}
            serverId={resolvedServerId}
            onToggle={toggleAgentGroup}
          />
        );
        // An open group lists its host row inside the rail with the rest of its rows.
        if (group.expanded) {
          return (
            <>
              {line}
              <IndentRail>{ownRow}</IndentRail>
            </>
          );
        }
        // Closed, the group stands in for its rows and the summaries of the turns they started.
        return line;
      },
      [resolvedServerId, toggleAgentGroup],
    );

    const renderUserMessageItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "user_message" }>) => {
        const group = item.agentFold?.group;
        if (group && !group.expanded) return renderAgentGroupLine(group, null);
        const canRewindPrompt = isPromptInActiveSegment(item.timelineCursor, activeSegmentStartSeq);
        const servedBy = getServedByLine(item.id);
        const bubble =
          item.sender && item.agentFold?.line ? (
            <AgentMessageLine
              id={item.id}
              sender={item.sender}
              text={item.text}
              timestamp={item.timestamp.getTime()}
              serverId={resolvedServerId}
              onToggle={toggleAgentMessageRow}
            />
          ) : (
            <UserMessage
              itemId={item.id}
              onCollapse={item.sender ? toggleAgentMessageRow : undefined}
              messageRowId={item.id}
              serverId={resolvedServerId}
              agentId={agentId}
              messageId={item.messageId}
              message={item.text}
              sender={item.sender}
              images={item.images}
              attachments={item.attachments}
              timestamp={item.timestamp.getTime()}
              capabilities={canRewindPrompt && !inSideQuestionPane ? context.capabilities : undefined}
              client={client}
              isFirstInGroup={layoutItem.isFirstInUserGroup}
              isLastInGroup={layoutItem.isLastInUserGroup}
              isPending={
                item.clientMessageId !== undefined &&
                pendingClientMessageIds.has(item.clientMessageId)
              }
            />
          );
        const message = servedBy ? (
          <>
            <ServedByAccountLine line={servedBy} />
            {bubble}
          </>
        ) : (
          bubble
        );
        return renderAgentGroupLine(group, message);
      },
      [
        activeSegmentStartSeq,
        context.capabilities,
        inSideQuestionPane,
        agentId,
        client,
        pendingClientMessageIds,
        resolvedServerId,
        getServedByLine,
        renderAgentGroupLine,
        toggleAgentMessageRow,
      ],
    );

    const renderAssistantMessageItem = useCallback(
      (layoutItem: StreamLayoutItem, item: Extract<StreamItem, { kind: "assistant_message" }>) => {
        return (
          <AssistantFileLinkResolverProvider
            client={client}
            serverId={resolvedServerId}
            workspaceId={context.workspaceId}
            workspaceRoot={workspaceRoot}
            onOpenWorkspaceFile={handleInlinePathPress}
            onOpenLocalhostUrl={handleLocalhostUrlPress}
            toast={toast}
          >
            <ChatFindExpansion messageId={getStreamItemMessageId(item)}>
              {(renderFullContent, findMark) => (
                <AssistantMessage
                  renderFullContent={renderFullContent}
                  findMark={findMark}
                  occurrenceKey={createAssistantImageOccurrenceKey({ agentId, itemId: item.id })}
                  messageId={item.id}
                  message={item.text}
                  timestamp={item.timestamp.getTime()}
                  workspaceRoot={workspaceRoot}
                  serverId={resolvedServerId}
                  client={client}
                  spacing={layoutItem.assistantSpacing}
                  phase={layoutItem.phase}
                />
              )}
            </ChatFindExpansion>
          </AssistantFileLinkResolverProvider>
        );
      },
      [
        agentId,
        client,
        context.workspaceId,
        handleLocalhostUrlPress,
        handleInlinePathPress,
        resolvedServerId,
        toast,
        workspaceRoot,
      ],
    );

    const renderSingleToolCallItem = useCallback(
      (
        item: Extract<StreamItem, { kind: "tool_call" }>,
        isLastInSequence: boolean,
        options: { maxDetailHeight?: number; standalone?: boolean } = {},
      ) => {
        const { payload } = item;

        if (payload.source === "agent") {
          const data = payload.data;

          if (
            data.name === "speak" &&
            data.detail.type === "unknown" &&
            typeof data.detail.input === "string" &&
            data.detail.input.trim()
          ) {
            return (
              <SpeakMessage
                message={data.detail.input}
                timestamp={item.timestamp.getTime()}
                isLastInSequence={isLastInSequence}
              />
            );
          }

          return (
            <ToolCallSlot
              itemId={item.id}
              agentId={agentId}
              itemTimestampMs={item.timestamp.getTime()}
              onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
              toolName={data.name}
              mcp={data.mcp}
              error={data.error}
              status={data.status}
              detail={data.detail}
              cwd={context.cwd}
              serverId={resolvedServerId}
              metadata={data.metadata}
              isLastInSequence={isLastInSequence}
              onOpenFilePath={handleToolCallOpenFile}
              standalone={options.standalone}
              maxDetailHeight={options.maxDetailHeight}
            />
          );
        }

        const data = payload.data;
        return (
          <ToolCallSlot
            itemId={item.id}
            agentId={agentId}
            itemTimestampMs={item.timestamp.getTime()}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
            toolName={data.toolName}
            args={data.arguments}
            result={data.result}
            status={data.status}
            isLastInSequence={isLastInSequence}
            onOpenFilePath={handleToolCallOpenFile}
            standalone={options.standalone}
            maxDetailHeight={options.maxDetailHeight}
          />
        );
      },
      [agentId, context.cwd, resolvedServerId, setInlineDetailsExpanded, handleToolCallOpenFile],
    );

    // Read through a stable event so live group updates do not change the renderer identity
    // every tick; history hosts whose group changed are revised through `historyRowRevision`.
    const getToolCallGroup = useStableEvent((hostId: string) =>
      presentation.groupsByHostId.get(hostId),
    );
    const renderToolCallItem = useCallback(
      (
        layoutItem: StreamLayoutItem,
        item: Extract<StreamItem, { kind: "tool_call" | "thought" }>,
      ) => {
        const group = getToolCallGroup(item.id);
        // Standalone non-groupable tool calls (`plan`, `speak`) keep their dedicated renderers in `renderSingleToolCallItem`.
        if (
          !group &&
          item.kind === "tool_call" &&
          !isGroupableToolCall(item, autoExpandReasoning)
        ) {
          return renderSingleToolCallItem(item, layoutItem.isLastInToolSequence);
        }
        const expanded = group ? expandedToolCallGroups.has(group.run.id) : false;
        return (
          <ToolCallRunRow
            item={item}
            group={group}
            isGroupExpanded={expanded}
            isLastInSequence={layoutItem.isLastInToolSequence}
            cwd={context.cwd}
            serverId={resolvedServerId}
            autoExpandReasoning={autoExpandReasoning}
            onGroupExpandedChange={setToolCallGroupExpanded}
            onOpenFilePath={handleToolCallOpenFile}
            onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
          >
            {group && expanded
              ? group.run.calls.map((call, index) => (
                  <React.Fragment key={call.id}>
                    {call.kind === "thought" ? (
                      // Reasoning is grouped only while Expand thinking is off, so an opened
                      // group shows each thought as a closed row like any other call.
                      <ThoughtSlot
                        itemId={call.id}
                        text={call.text}
                        status={call.status}
                        isLastInSequence={index === group.run.calls.length - 1}
                        defaultExpanded={false}
                        maxDetailHeight={TOOL_CALL_RUN_DETAIL_MAX_HEIGHT}
                        standalone={false}
                        onInlineDetailsExpandedChangeByItemId={setInlineDetailsExpanded}
                      />
                    ) : (
                      renderSingleToolCallItem(call, index === group.run.calls.length - 1, {
                        maxDetailHeight: TOOL_CALL_RUN_DETAIL_MAX_HEIGHT,
                        standalone: false,
                      })
                    )}
                  </React.Fragment>
                ))
              : null}
          </ToolCallRunRow>
        );
      },
      [
        autoExpandReasoning,
        context.cwd,
        expandedToolCallGroups,
        getToolCallGroup,
        handleToolCallOpenFile,
        renderSingleToolCallItem,
        resolvedServerId,
        setInlineDetailsExpanded,
        setToolCallGroupExpanded,
      ],
    );

    const renderStreamItemContent = useCallback(
      (item: StreamItem, layoutItem: StreamLayoutItem) => {
        switch (item.kind) {
          case "user_message":
            if (isWarmPingRow(item, layoutItem.aboveItem)) return null;
            if (item.resume) return <ResumeMarker reason={item.resume.reason} prompt={item.text} />;
            return renderUserMessageItem(layoutItem, item);

          case "assistant_message":
            if (isWarmPingRow(item, layoutItem.aboveItem)) return null;
            return renderAssistantMessageItem(layoutItem, item);

          case "thought":
            return renderToolCallItem(layoutItem, item);

          case "tool_call": {
            const group = item.agentFold?.group;
            if (group && !group.expanded) return renderAgentGroupLine(group, null);
            return renderAgentGroupLine(group, renderToolCallItem(layoutItem, item));
          }

          case "turn_summary":
            return <TurnSummaryLine item={item} onExpandedChange={setTurnExpanded} />;

          case "notification":
            return <Notification level={item.level} message={item.message} />;

          case "todo_list":
            return <TodoListCard items={item.items} activity={item.activity} />;

          case "compaction":
            return (
              <CompactionMarker
                status={item.status}
                trigger={item.trigger}
                preTokens={item.preTokens}
              />
            );

          case "provider_switch":
            return (
              <ProviderSwitchMarker
                serverId={resolvedServerId}
                fromProvider={item.fromProvider}
                toProvider={item.toProvider}
                fromModel={item.fromModel}
                toModel={item.toModel}
                context={item.context}
              />
            );

          case "plugin":
            return (
              <PluginTimelineItemView agentId={agentId} item={item} serverId={resolvedServerId} />
            );

          default:
            return null;
        }
      },
      [
        agentId,
        renderUserMessageItem,
        renderAssistantMessageItem,
        renderToolCallItem,
        setTurnExpanded,
        resolvedServerId,
        renderAgentGroupLine,
      ],
    );

    // A warm-up turn renders no rows, so it has no work to put a footer under.
    const bottomTurnFooterHost =
      streamLayout.auxiliaryTurnFooter && !isWarmPingTurnHost(streamLayout.auxiliaryTurnFooter)
        ? streamLayout.auxiliaryTurnFooter
        : null;

    const renderStreamItem = useCallback<RenderStreamItem>(
      (item, layoutItem) => {
        const content = renderStreamItemContent(item, layoutItem);
        const warmUps = getWarmUpStretch(item.id);
        return renderStreamItemWithTurnFooter({
          after: warmUps ? (
            <CacheWarmStretchMarker
              count={warmUps.count}
              firstAt={warmUps.firstAt}
              lastAt={warmUps.lastAt}
            />
          ) : null,
          content,
          layoutItem,
          turnIndent: getTurnIndent(layoutItem),
          strategy: streamRenderStrategy,
          supportsTimelineCursor: supportsAgentForkContextCursor,
          supportsNativeFork,
          serverId: resolvedServerId,
          client,
          onForkAssistantTurn: readOnly ? undefined : handleForkAssistantTurn,
        });
      },
      [
        getTurnIndent,
        getWarmUpStretch,
        client,
        handleForkAssistantTurn,
        readOnly,
        renderStreamItemContent,
        resolvedServerId,
        streamRenderStrategy,
        supportsAgentForkContextCursor,
        supportsNativeFork,
      ],
    );

    const pendingPermissionItems = useMemo(
      () => Array.from(pendingPermissions.values()).filter((perm) => perm.agentId === agentId),
      [pendingPermissions, agentId],
    );

    const pendingPermissionsNode = useMemo(
      () =>
        renderPendingPermissionsNode({
          pendingPermissions: pendingPermissionItems,
          client,
          readOnly,
        }),
      [client, pendingPermissionItems, readOnly],
    );
    const turnFooterNode = useMemo(
      () =>
        isTurnActive || bottomTurnFooterHost ? (
          <>
            <TurnFooter
              isRunning={isTurnActive}
              inFlightTurnStartedAt={baseRenderModel.turnTiming.runningStartedAt}
              host={bottomTurnFooterHost}
              strategy={streamRenderStrategy}
              supportsTimelineCursor={supportsAgentForkContextCursor}
              supportsNativeFork={supportsNativeFork}
              serverId={resolvedServerId}
              client={client}
              onForkAssistantTurn={readOnly ? undefined : handleForkAssistantTurn}
              onForkInFlightTurn={readOnly ? undefined : handleForkInFlightTurn}
            />
            {footerWarmUps ? (
              <View style={stylesheet.contentWrapper}>
                <CacheWarmStretchMarker
                  count={footerWarmUps.count}
                  firstAt={footerWarmUps.firstAt}
                  lastAt={footerWarmUps.lastAt}
                />
              </View>
            ) : null}
          </>
        ) : null,
      [
        client,
        footerWarmUps,
        handleForkAssistantTurn,
        handleForkInFlightTurn,
        readOnly,
        isTurnActive,
        baseRenderModel.turnTiming.runningStartedAt,
        bottomTurnFooterHost,
        resolvedServerId,
        streamRenderStrategy,
        supportsAgentForkContextCursor,
        supportsNativeFork,
      ],
    );
    const rateLimitCooldownNode = useMemo(
      () =>
        context.rateLimitCooldown ? (
          <RateLimitCooldownBanner
            serverId={resolvedServerId}
            agentId={agentId}
            cooldown={context.rateLimitCooldown}
            onToastError={toast?.error}
          />
        ) : null,
      [context.rateLimitCooldown, resolvedServerId, agentId, toast],
    );
    const closedPermission = useClosedPermission(resolvedServerId, agentId);
    const closedPermissionNode = useMemo(
      () =>
        closedPermission ? (
          <ClosedPermissionBanner
            serverId={resolvedServerId}
            agentId={agentId}
            closed={closedPermission}
            readOnly={readOnly}
            onToastError={toast?.error}
          />
        ) : null,
      [closedPermission, resolvedServerId, agentId, readOnly, toast],
    );

    const renderModel = useMemo<AgentStreamRenderModel>(() => {
      return {
        ...baseRenderModel,
        boundary: baseRenderModel.boundary,
        auxiliary: {
          pendingPermissions: pendingPermissionsNode,
          turnFooter: turnFooterNode,
          rateLimitCooldown: rateLimitCooldownNode,
          closedPermission: closedPermissionNode,
        },
      };
    }, [
      baseRenderModel,
      pendingPermissionsNode,
      turnFooterNode,
      rateLimitCooldownNode,
      closedPermissionNode,
    ]);

    const emptyStateStyle = useMemo(() => [stylesheet.emptyState, stylesheet.contentWrapper], []);
    const scrollToBottomOffset = resolveBottomOverlayControlOffset(bottomOverlayControlClearance);
    const listEmptyComponent = useMemo(
      () =>
        renderListEmptyComponent({
          renderModel,
          emptyStateStyle,
          emptyText: t("agentStream.empty"),
        }),
      [renderModel, emptyStateStyle, t],
    );

    const { boundary, auxiliary } = renderModel;

    const layoutHistoryItemById = useMemo(() => {
      const itemById = new Map<string, StreamLayoutItem>();
      for (const item of streamLayout.history) {
        itemById.set(item.item.id, item);
      }
      return itemById;
    }, [streamLayout.history]);

    const layoutLiveHeadItemById = useMemo(() => {
      const itemById = new Map<string, StreamLayoutItem>();
      for (const item of streamLayout.liveHead) {
        itemById.set(item.item.id, item);
      }
      return itemById;
    }, [streamLayout.liveHead]);

    const handleReadingPositionChange = useStableEvent((rowId: string | null) => {
      const row =
        rowId === null
          ? undefined
          : (layoutHistoryItemById.get(rowId) ?? layoutLiveHeadItemById.get(rowId));
      chatOutline.reportReadingPosition(row?.item.timelineCursor?.seq ?? null);
    });

    const renderHistoryRow = useCallback(
      (item: StreamItem) =>
        renderStreamRow({
          item,
          layoutItemById: layoutHistoryItemById,
          renderStreamItem,
          viewportRef,
        }),
      [layoutHistoryItemById, renderStreamItem],
    );

    const renderHistoryVirtualizedRow = useCallback<
      StreamSegmentRenderers["renderHistoryVirtualizedRow"]
    >((item) => renderHistoryRow(item), [renderHistoryRow]);
    const renderHistoryMountedRow = useCallback<StreamSegmentRenderers["renderHistoryMountedRow"]>(
      (item) => renderHistoryRow(item),
      [renderHistoryRow],
    );
    // useStableEvent keeps the function reference stable across flushes.
    // layoutLiveHeadItemById and renderStreamItem are read from the ref at call time,
    // so the live-head render always uses the latest layout without causing renderers
    // to be a new object on every text-chunk flush.
    const renderLiveHeadRow: StreamSegmentRenderers["renderLiveHeadRow"] = useStableEvent(
      (item: StreamItem) =>
        renderStreamRow({
          item,
          layoutItemById: layoutLiveHeadItemById,
          renderStreamItem,
          viewportRef,
        }),
    );
    const insideChatFooter = useInsidePluginChatFooter();
    const hasChatFooterItems = useInstalledPlugins().some(
      (plugin) => plugin.serverId === resolvedServerId && plugin.chatFooterItems.length > 0,
    );
    const pluginFooters = useMemo(
      () =>
        !readOnly && !insideChatFooter && hasChatFooterItems ? (
          <PluginChatFooterItems agentId={agentId} serverId={resolvedServerId} />
        ) : null,
      [readOnly, insideChatFooter, hasChatFooterItems, agentId, resolvedServerId],
    );
    const renderLiveAuxiliary = useCallback<StreamSegmentRenderers["renderLiveAuxiliary"]>(() => {
      const existingTailSpacing =
        auxiliary.turnFooter && !auxiliary.pendingPermissions ? TURN_FOOTER_BOTTOM_SPACING : 0;
      const bottomOverlayInset = resolveBottomOverlayTailInset({
        requiredTailClearance: bottomOverlayTailClearance,
        existingTailSpacing,
      });
      return renderLiveAuxiliaryNode({
        pendingPermissions: auxiliary.pendingPermissions,
        turnFooter: auxiliary.turnFooter,
        rateLimitCooldown: auxiliary.rateLimitCooldown,
        closedPermission: auxiliary.closedPermission,
        bottomOverlayInset,
      });
    }, [
      auxiliary.pendingPermissions,
      auxiliary.turnFooter,
      auxiliary.rateLimitCooldown,
      auxiliary.closedPermission,
      bottomOverlayTailClearance,
    ]);

    const renderers = useMemo<StreamSegmentRenderers>(
      () => ({
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      }),
      [
        renderHistoryVirtualizedRow,
        renderHistoryMountedRow,
        renderLiveHeadRow,
        renderLiveAuxiliary,
      ],
    );

    const streamScrollEnabled =
      !streamRenderStrategy.shouldDisableParentScrollOnInlineDetailsExpansion() ||
      expandedInlineToolCallIds.size === 0;
    const { nestedItemIds } = presentation.turns;
    const historyRowRevision = useMemo(
      () => ({
        contentById: {
          has: (id: string) => presentation.historyGroupUpdatesByHostId.has(id),
        },
        displayStateById: {
          // An opened lone call also marks its future group open; that row stays unrevised
          // until a group actually forms there.
          has: (id: string) =>
            (expandedToolCallGroups.has(id) && getToolCallGroup(id) !== undefined) ||
            nestedItemIds.has(id) ||
            (warmUpStretches.has(id) && id !== footerWarmUpHostId) ||
            servedByLines.has(id),
        },
        globalDisplayState: isMobile,
      }),
      [
        expandedToolCallGroups,
        getToolCallGroup,
        isMobile,
        nestedItemIds,
        presentation.historyGroupUpdatesByHostId,
        warmUpStretches,
        footerWarmUpHostId,
        servedByLines,
      ],
    );
    const liveHeadRowRevision = useMemo(
      () => ({ expandedToolCallGroups, warmUpStretches, footerWarmUpHostId, servedByLines }),
      [expandedToolCallGroups, warmUpStretches, footerWarmUpHostId, servedByLines],
    );

    const findItems = useMemo(
      () => [...effectiveStreamItems, ...(effectiveStreamHead ?? [])],
      [effectiveStreamItems, effectiveStreamHead],
    );
    return (
      <ChatFind
        agentId={agentId}
        serverId={resolvedServerId}
        epoch={timelineEpoch}
        rewindSeq={timelineRewindSeq}
        items={findItems}
        viewportRef={viewportRef}
        revealLoadedMessage={revealLoadedMessage}
        visibleMessageIds={mountedMessageIds}
      >
        <ToolCallSheetProvider>
          <AssistantSelectionCopySurface style={stylesheet.container}>
            <MessageOuterSpacingProvider disableOuterSpacing>
              <PromptCacheMoneyProvider serverId={resolvedServerId} agentId={agentId}>
              <ToolCallExpansionContext.Provider value={toolCallExpansion}>
                <UserMessageExpansionContext.Provider value={userMessageExpansion}>
                  {streamRenderStrategy.render({
                    readingRowReplacements: presentation.readingRowReplacements,
                    agentId,
                    segments: renderModel.segments,
                    historyRowRevision,
                    liveHeadRowRevision,
                    boundary,
                    renderers,
                    listEmptyComponent,
                    pluginFooters,
                    viewportRef,
                    routeBottomAnchorRequest,
                    isAuthoritativeHistoryReady,
                    isInitialHistoryLoading,
                    revealInitialHistory,
                    onInitialHistoryVisibilityChange,
                    onNearBottomChange: nearBottom.set,
                    onReadingPositionChange: handleReadingPositionChange,
                    onNearHistoryStart: loadOlder,
                    isLoadingOlderHistory: isLoadingOlder,
                    hasOlderHistory: hasOlder,
                    olderHistoryProgressKey: progressKey,
                    scrollEnabled: streamScrollEnabled,
                    listStyle: stylesheet.list,
                    baseListContentContainerStyle: isMobile
                      ? stylesheet.listContentContainerCompact
                      : stylesheet.listContentContainerWide,
                    forwardListContentContainerStyle: stylesheet.forwardListContentContainer,
                    contentMaxWidth,
                    outlineInset,
                  })}
                </UserMessageExpansionContext.Provider>
              </ToolCallExpansionContext.Provider>
              </PromptCacheMoneyProvider>
            </MessageOuterSpacingProvider>
            {outlineInset > 0 && chatOutline.prompts.length >= 2 ? (
              <ChatOutlineRail
                prompts={chatOutline.prompts}
                activePrompt={chatOutline.activePrompt}
                onJumpToPrompt={chatOutline.jumpToPrompt}
              />
            ) : null}
            <ScrollToBottomButton
              nearBottom={nearBottom}
              isTimelineDetached={isTimelineDetached}
              bottomOffset={scrollToBottomOffset}
              onPress={scrollToBottom}
            />
          </AssistantSelectionCopySurface>
        </ToolCallSheetProvider>
      </ChatFind>
    );
  },
);

function agentCapabilityFlagsEqual(
  left: AgentCapabilityFlags | undefined,
  right: AgentCapabilityFlags | undefined,
): boolean {
  return AGENT_CAPABILITY_FLAG_KEYS.every((key) => left?.[key] === right?.[key]);
}

function collectAgentProjectPlacementDiffs(
  left: AgentScreenAgent["projectPlacement"],
  right: AgentScreenAgent["projectPlacement"],
): string[] {
  const reasons: string[] = [];
  if (left?.checkout?.cwd !== right?.checkout?.cwd) {
    reasons.push("agent.projectPlacement.checkout.cwd");
  }
  if (left?.checkout?.isGit !== right?.checkout?.isGit) {
    reasons.push("agent.projectPlacement.checkout.isGit");
  }
  if (left?.projectName !== right?.projectName) {
    reasons.push("agent.projectPlacement.projectName");
  }
  if (left?.projectKey !== right?.projectKey) {
    reasons.push("agent.projectPlacement.projectKey");
  }
  return reasons;
}

function collectAgentSetupDiffs(left: AgentScreenAgent, right: AgentScreenAgent): string[] {
  const reasons: string[] = [];
  if (left.provider !== right.provider) reasons.push("agent.provider");
  if (left.currentModeId !== right.currentModeId) reasons.push("agent.currentModeId");
  if (left.model !== right.model) reasons.push("agent.model");
  if (left.thinkingOptionId !== right.thinkingOptionId) {
    reasons.push("agent.thinkingOptionId");
  }
  if (left.runtimeInfo?.modeId !== right.runtimeInfo?.modeId) {
    reasons.push("agent.runtimeInfo.modeId");
  }
  if (left.runtimeInfo?.model !== right.runtimeInfo?.model) {
    reasons.push("agent.runtimeInfo.model");
  }
  if (left.runtimeInfo?.thinkingOptionId !== right.runtimeInfo?.thinkingOptionId) {
    reasons.push("agent.runtimeInfo.thinkingOptionId");
  }
  if (left.options !== right.options) reasons.push("agent.options");
  if (left.controls !== right.controls) reasons.push("agent.controls");
  return reasons;
}

function collectAgentScreenAgentDiffs(left: AgentScreenAgent, right: AgentScreenAgent): string[] {
  const reasons: string[] = [];
  if (left.serverId !== right.serverId) reasons.push("agent.serverId");
  if (left.id !== right.id) reasons.push("agent.id");
  if (left.workspaceId !== right.workspaceId) reasons.push("agent.workspaceId");
  if (left.status !== right.status) reasons.push("agent.status");
  if (left.cwd !== right.cwd) reasons.push("agent.cwd");
  if (!agentCapabilityFlagsEqual(left.capabilities, right.capabilities)) {
    reasons.push("agent.capabilities");
  }
  if (left.lastError !== right.lastError) reasons.push("agent.lastError");
  if (left.rateLimitCooldown !== right.rateLimitCooldown) reasons.push("agent.rateLimitCooldown");
  reasons.push(...collectAgentSetupDiffs(left, right));
  reasons.push(...collectAgentProjectPlacementDiffs(left.projectPlacement, right.projectPlacement));
  return reasons;
}

function bottomAnchorRouteRequestsEqual(
  left: BottomAnchorRouteRequest | null | undefined,
  right: BottomAnchorRouteRequest | null | undefined,
): boolean {
  return (
    left?.agentId === right?.agentId &&
    left?.reason === right?.reason &&
    left?.requestKey === right?.requestKey
  );
}

function historyPaginationPropsEqual(
  left: AgentStreamViewProps["historyPagination"],
  right: AgentStreamViewProps["historyPagination"],
): boolean {
  return (
    left?.hasOlder === right?.hasOlder &&
    left?.isLoadingOlder === right?.isLoadingOlder &&
    left?.progressKey === right?.progressKey &&
    left?.onLoadOlder === right?.onLoadOlder
  );
}

function agentStreamViewPropsEqual(
  left: AgentStreamViewProps,
  right: AgentStreamViewProps,
): boolean {
  const reasons: string[] = [];
  if (left.agentId !== right.agentId) reasons.push("agentId");
  if (left.serverId !== right.serverId) reasons.push("serverId");
  reasons.push(...collectAgentScreenAgentDiffs(left.context, right.context));
  if (left.streamItems !== right.streamItems) reasons.push("streamItems");
  if (left.streamHead !== right.streamHead) reasons.push("streamHead");
  if (left.pendingPermissions !== right.pendingPermissions) reasons.push("pendingPermissions");
  if (left.pendingMessageSubmissions !== right.pendingMessageSubmissions) {
    reasons.push("pendingMessageSubmissions");
  }
  if (left.turnPresentation !== right.turnPresentation) reasons.push("turnPresentation");
  if (
    !bottomAnchorRouteRequestsEqual(left.routeBottomAnchorRequest, right.routeBottomAnchorRequest)
  ) {
    reasons.push("routeBottomAnchorRequest");
  }
  if (left.isAuthoritativeHistoryReady !== right.isAuthoritativeHistoryReady) {
    reasons.push("isAuthoritativeHistoryReady");
  }
  if (left.isInitialHistoryLoading !== right.isInitialHistoryLoading) {
    reasons.push("isInitialHistoryLoading");
  }
  if (left.revealInitialHistory !== right.revealInitialHistory) {
    reasons.push("revealInitialHistory");
  }
  if (left.onInitialHistoryVisibilityChange !== right.onInitialHistoryVisibilityChange) {
    reasons.push("onInitialHistoryVisibilityChange");
  }
  if (left.bottomOverlayTailClearance !== right.bottomOverlayTailClearance) {
    reasons.push("bottomOverlayTailClearance");
  }
  if (left.bottomOverlayControlClearance !== right.bottomOverlayControlClearance) {
    reasons.push("bottomOverlayControlClearance");
  }
  if (left.toast !== right.toast) reasons.push("toast");
  if (left.onOpenWorkspaceFile !== right.onOpenWorkspaceFile) reasons.push("onOpenWorkspaceFile");
  if (left.readOnly !== right.readOnly) reasons.push("readOnly");
  if (!historyPaginationPropsEqual(left.historyPagination, right.historyPagination)) {
    reasons.push("historyPagination");
  }
  recordRenderProfileReasons(`AgentStreamView:${right.agentId}`, reasons);
  return reasons.length === 0;
}

export const AgentStreamView = memo(AgentStreamViewComponent, agentStreamViewPropsEqual);
AgentStreamView.displayName = "AgentStreamView";

interface ToolCallSlotProps extends Omit<
  ComponentProps<typeof ToolCall>,
  "onInlineDetailsExpandedChange"
> {
  itemId: string;
  agentId?: string;
  itemTimestampMs?: number;
  onInlineDetailsExpandedChangeByItemId: (itemId: string, expanded: boolean) => void;
}

interface ThoughtSlotProps {
  itemId: string;
  onInlineDetailsExpandedChangeByItemId: (itemId: string, expanded: boolean) => void;
  text: string;
  status: Extract<StreamItem, { kind: "thought" }>["status"];
  isLastInSequence: boolean;
  defaultExpanded: boolean;
  standalone?: boolean;
  maxDetailHeight?: number;
}

// Reasoning text is paced the same way assistant text is; see @/hooks/use-revealed-text.
function ThoughtSlot({
  itemId,
  onInlineDetailsExpandedChangeByItemId,
  text,
  status,
  isLastInSequence,
  defaultExpanded,
  standalone,
  maxDetailHeight,
}: ThoughtSlotProps) {
  const revealedText = useRevealedText(text, status === "ready" ? "complete" : "streaming");
  return (
    <ToolCallSlot
      itemId={itemId}
      onInlineDetailsExpandedChangeByItemId={onInlineDetailsExpandedChangeByItemId}
      toolName="thinking"
      args={revealedText.trimEnd()}
      status={status === "ready" ? "completed" : "executing"}
      isLastInSequence={isLastInSequence}
      defaultExpanded={defaultExpanded}
      standalone={standalone}
      maxDetailHeight={maxDetailHeight}
      forceInline={defaultExpanded}
    />
  );
}

function ToolCallSlot({
  itemId,
  agentId,
  itemTimestampMs,
  onInlineDetailsExpandedChangeByItemId,
  ...rest
}: ToolCallSlotProps) {
  const handleExpandedChange = useCallback(
    (expanded: boolean) => onInlineDetailsExpandedChangeByItemId(itemId, expanded),
    [onInlineDetailsExpandedChangeByItemId, itemId],
  );
  const occurrenceContext = useMemo(
    () => ({
      occurrenceKey: agentId ? createAssistantImageOccurrenceKey({ agentId, itemId }) : undefined,
      itemTimestampMs,
    }),
    [agentId, itemId, itemTimestampMs],
  );
  return (
    <MarkdownOccurrenceContext.Provider value={occurrenceContext}>
      <ToolCall {...rest} itemId={itemId} onInlineDetailsExpandedChange={handleExpandedChange} />
    </MarkdownOccurrenceContext.Provider>
  );
}

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const ThemedCheckIcon = withUnistyles(Check);
const ThemedXIcon = withUnistyles(X);

const primaryColorMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
});
const mutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

const pressableStyle = ({
  pressed,
  hovered = false,
}: PressableStateCallbackType & { hovered?: boolean }) => [
  permissionStyles.optionButton,
  hovered ? permissionStyles.optionButtonHovered : null,
  pressed ? permissionStyles.optionButtonPressed : null,
];

interface PermissionActionButtonProps {
  action: AgentPermissionAction;
  isRespondingAction: boolean;
  isResponding: boolean;
  isPrimary: boolean;
  Icon: typeof ThemedCheckIcon;
  testID: string;
  onPress: (action: AgentPermissionAction) => void;
}

function PermissionActionButton({
  action,
  isRespondingAction,
  isResponding,
  isPrimary,
  Icon,
  testID,
  onPress,
}: PermissionActionButtonProps) {
  const handlePress = useCallback(() => onPress(action), [onPress, action]);
  const optionTextStyle = isPrimary
    ? [permissionStyles.optionText, permissionStyles.optionTextPrimary]
    : permissionStyles.optionText;
  const colorMapping = isPrimary ? primaryColorMapping : mutedColorMapping;
  return (
    <Pressable testID={testID} style={pressableStyle} onPress={handlePress} disabled={isResponding}>
      {isRespondingAction ? (
        <ThemedLoadingSpinner size="small" uniProps={colorMapping} />
      ) : (
        <View style={permissionStyles.optionContent}>
          <Icon size={14} uniProps={colorMapping} />
          <Text style={optionTextStyle}>{action.label}</Text>
        </View>
      )}
    </Pressable>
  );
}

function PermissionRequestCard({
  permission,
  client,
  readOnly = false,
}: {
  permission: PendingPermission;
  client: DaemonClient | null;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const isMobile = useIsCompactFormFactor();

  const { request } = permission;
  const isPlanRequest = request.kind === "plan";
  const title = isPlanRequest
    ? t("agentStream.permission.plan")
    : (permissionRequestTitle(request) ?? t("agentStream.permission.required"));
  const description = request.description ?? "";
  const resolvedToolCallDetail = useMemo(
    () =>
      request.detail ?? {
        type: "unknown" as const,
        input: request.input ?? null,
        output: null,
      },
    [request.detail, request.input],
  );
  const resolvedActions = useMemo((): AgentPermissionAction[] => {
    if (request.kind === "question") {
      return [];
    }
    if (Array.isArray(request.actions) && request.actions.length > 0) {
      return request.actions;
    }
    return [
      {
        id: "reject",
        label: t("agentStream.permission.deny"),
        behavior: "deny",
        variant: "danger",
        intent: "dismiss",
      },
      {
        id: "accept",
        label: isPlanRequest
          ? t("agentStream.permission.implement")
          : t("agentStream.permission.accept"),
        behavior: "allow",
        variant: "primary",
      },
    ];
  }, [isPlanRequest, request, t]);

  const planMarkdown = useMemo(() => {
    if (!request) {
      return undefined;
    }
    const planFromMetadata =
      typeof request.metadata?.planText === "string" ? request.metadata.planText : undefined;
    if (planFromMetadata) {
      return planFromMetadata;
    }
    const candidate = request.input?.["plan"];
    if (typeof candidate === "string") {
      return candidate;
    }
    return undefined;
  }, [request]);

  const permissionMutation = useMutation({
    mutationFn: async (input: {
      agentId: string;
      requestId: string;
      response: AgentPermissionResponse;
    }) => {
      if (!client) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      return client.respondToPermissionAndWait(
        input.agentId,
        input.requestId,
        input.response,
        15000,
      );
    },
  });
  const {
    reset: resetPermissionMutation,
    mutateAsync: respondToPermission,
    isPending: isResponding,
  } = permissionMutation;

  const [respondingActionId, setRespondingActionId] = useState<string | null>(null);

  useEffect(() => {
    resetPermissionMutation();
    setRespondingActionId(null);
  }, [permission.request.id, resetPermissionMutation]);
  const handleResponse = useCallback(
    (response: AgentPermissionResponse) => {
      respondToPermission({
        agentId: permission.agentId,
        requestId: permission.request.id,
        response,
      }).catch((error) => {
        console.error("[PermissionRequestCard] Failed to respond to permission:", error);
      });
    },
    [permission.agentId, permission.request.id, respondToPermission],
  );
  const handleActionPress = useCallback(
    (action: AgentPermissionAction) => {
      setRespondingActionId(action.id);
      if (action.behavior === "allow") {
        handleResponse({
          behavior: "allow",
          selectedActionId: action.id,
        });
        return;
      }
      handleResponse({
        behavior: "deny",
        selectedActionId: action.id,
        message: "Denied by user",
      });
    },
    [handleResponse],
  );

  const optionsContainerStyle = useMemo(
    () => [
      permissionStyles.optionsContainer,
      !isMobile && permissionStyles.optionsContainerDesktop,
    ],
    [isMobile],
  );

  const occurrenceContext = useMemo(
    () => ({
      occurrenceKey: createAssistantImageOccurrenceKey({
        agentId: permission.agentId,
        itemId: `permission:${permission.request.id}`,
      }),
    }),
    [permission.agentId, permission.request.id],
  );

  if (request.kind === "question") {
    const responseFailed =
      permissionMutation.isError &&
      permissionMutation.variables?.agentId === permission.agentId &&
      permissionMutation.variables?.requestId === permission.request.id;
    const responseError = responseFailed ? t("message.question.responseFailed") : null;
    return (
      <MarkdownOccurrenceContext.Provider value={occurrenceContext}>
        <QuestionFormCard
          permission={permission}
          onRespond={handleResponse}
          isResponding={isResponding}
          responseError={responseError}
        />
      </MarkdownOccurrenceContext.Provider>
    );
  }

  if (readOnly) {
    return (
      <View style={permissionStyles.container}>
        <Text style={permissionStyles.title}>{title}</Text>
        {description ? <Text style={permissionStyles.description}>{description}</Text> : null}
        <Text style={permissionStyles.question}>{t("interactionLock.lockedToast")}</Text>
      </View>
    );
  }

  const footer = (
    <>
      <Text testID="permission-request-question" style={permissionStyles.question}>
        {t("agentStream.permission.question")}
      </Text>

      <View style={optionsContainerStyle}>
        {resolvedActions.map((action) => {
          const isPrimary = action.variant === "primary";
          const isRespondingAction = respondingActionId === action.id;
          const Icon = action.behavior === "allow" ? ThemedCheckIcon : ThemedXIcon;
          let testID: string;
          if (action.behavior === "deny") testID = "permission-request-deny";
          else if (action.id === "accept" || action.id === "implement")
            testID = "permission-request-accept";
          else testID = `permission-request-action-${action.id}`;

          return (
            <PermissionActionButton
              key={action.id}
              action={action}
              isRespondingAction={isRespondingAction}
              isResponding={isResponding}
              isPrimary={isPrimary}
              Icon={Icon}
              testID={testID}
              onPress={handleActionPress}
            />
          );
        })}
      </View>
    </>
  );

  if (isPlanRequest && planMarkdown) {
    return (
      <MarkdownOccurrenceContext.Provider value={occurrenceContext}>
        <PlanCard
          title={title}
          description={description}
          text={planMarkdown}
          outcome="pending"
          footer={footer}
          testID="permission-plan-card"
          disableOuterSpacing
        />
      </MarkdownOccurrenceContext.Provider>
    );
  }

  return (
    <MarkdownOccurrenceContext.Provider value={occurrenceContext}>
      <View style={permissionStyles.container}>
        <Text style={permissionStyles.title}>{title}</Text>

        {description ? <Text style={permissionStyles.description}>{description}</Text> : null}

        {planMarkdown ? (
          <PlanCard
            title={t("agentStream.permission.proposedPlan")}
            text={planMarkdown}
            testID="permission-plan-card"
            disableOuterSpacing
          />
        ) : null}

        {!isPlanRequest ? (
          <ToolCallDetailsContent detail={resolvedToolCallDetail} maxHeight={200} />
        ) : null}

        {footer}
      </View>
    </MarkdownOccurrenceContext.Provider>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  contentWrapper: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  listContentContainerCompact: {
    paddingVertical: 0,
    flexGrow: 1,
    paddingHorizontal: theme.spacing[3],
  },
  listContentContainerWide: {
    paddingVertical: 0,
    flexGrow: 1,
    paddingHorizontal: theme.spacing[4],
  },
  forwardListContentContainer: {
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[4],
  },
  list: {
    flex: 1,
  },
  streamItemWrapper: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    alignSelf: "center",
    paddingHorizontal: theme.spacing[2],
  },
  emptyState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: theme.spacing[12],
  },
  permissionsContainer: {
    gap: theme.spacing[2],
  },
  listHeaderContent: {
    gap: theme.spacing[3],
  },
  syncingIndicator: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    paddingLeft: theme.spacing[2],
  },
  syncingIndicatorText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  emptyStateText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  scrollToBottomContainer: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
  },
  scrollToBottomButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: theme.colors.surface2,
    alignItems: "center",
    justifyContent: "center",
    ...theme.shadow.sm,
  },
  scrollToBottomIcon: {
    color: theme.colors.foreground,
  },
}));

const permissionStyles = StyleSheet.create((theme) => ({
  container: {
    marginVertical: theme.spacing[3],
    padding: theme.spacing[3],
    borderRadius: theme.spacing[2],
    borderWidth: 1,
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.border,
  },
  title: {
    fontSize: theme.fontSize.base,
    lineHeight: 22,
    color: theme.colors.foreground,
  },
  description: {
    fontSize: theme.fontSize.base,
    lineHeight: 20,
    color: theme.colors.foregroundMuted,
  },
  section: {
    gap: theme.spacing[2],
  },
  sectionTitle: {
    fontSize: theme.fontSize.sm,
  },
  question: {
    fontSize: theme.fontSize.base,
    marginTop: theme.spacing[1],
    marginBottom: theme.spacing[1],
    color: theme.colors.foregroundMuted,
  },
  optionsContainer: {
    gap: theme.spacing[2],
  },
  optionsContainerDesktop: {
    flexDirection: "row",
    justifyContent: "flex-start",
    alignItems: "center",
    width: "100%",
  },
  optionButton: {
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    borderWidth: theme.borderWidth[1],
    backgroundColor: theme.colors.surface1,
    borderColor: theme.colors.borderAccent,
  },
  optionButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  optionButtonPressed: {
    opacity: 0.9,
  },
  optionContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  optionText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
  },
  optionTextPrimary: {
    color: theme.colors.foreground,
  },
}));

interface StreamItemWrapperProps {
  gapBelow: number;
  turnIndent: TurnIndent;
  children: ReactNode;
}

function StreamItemWrapper({ gapBelow, turnIndent, children }: StreamItemWrapperProps) {
  const wrapperStyle = useMemo(
    () => [
      stylesheet.streamItemWrapper,
      { marginBottom: turnIndent === "nested" || turnIndent === "openedHost" ? 0 : gapBelow },
    ],
    [gapBelow, turnIndent],
  );
  const gapStyle = useMemo(() => ({ paddingBottom: gapBelow }), [gapBelow]);
  switch (turnIndent) {
    case "none":
    case "openedHost":
      return (
        <View style={wrapperStyle}>
          {children}
          {turnIndent === "openedHost" ? <IndentRail style={gapStyle} /> : null}
        </View>
      );
    case "nested":
      return (
        <View style={wrapperStyle}>
          <IndentRail style={gapStyle}>{children}</IndentRail>
        </View>
      );
    case "lastNested":
      return (
        <View style={wrapperStyle}>
          <IndentRail>{children}</IndentRail>
        </View>
      );
  }
}
