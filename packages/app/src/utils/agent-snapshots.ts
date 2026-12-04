import type {
  AgentCacheWarmPause,
  AgentSnapshotPayload,
  AgentWakeUpHold,
} from "@getpaseo/protocol/messages";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import {
  TURN_LIVENESS_IDLE,
  type ActiveTurnIdentity,
  type TurnLiveness,
} from "@/timeline/turn-liveness";
import type { GatewayAccountChange } from "@getpaseo/protocol/agent-cache-warm";
import type { Agent } from "@/stores/session-store";

function normalizeActiveTurn(
  snapshot: AgentSnapshotPayload,
  lastUserMessageAt: Date | null,
): ActiveTurnIdentity | null {
  if (snapshot.activeTurn === null) return null;
  if (snapshot.activeTurn) {
    return {
      turnId: snapshot.activeTurn.turnId,
      startedAt: snapshot.activeTurn.startedAt ? new Date(snapshot.activeTurn.startedAt) : null,
    };
  }
  return snapshot.status === "running" ? { turnId: null, startedAt: lastUserMessageAt } : null;
}

function normalizeTurn(
  snapshot: AgentSnapshotPayload,
  lastUserMessageAt: Date | null,
): TurnLiveness {
  const activeTurn = normalizeActiveTurn(snapshot, lastUserMessageAt);
  if (activeTurn) {
    return { phase: "open", ...activeTurn, cancellationRequestId: null };
  }
  if (snapshot.nextTurnPending) {
    return { phase: "pending_next", cancellationRequestId: null };
  }
  return TURN_LIVENESS_IDLE;
}

function projectActiveTurn(
  agent: Agent,
): Pick<AgentSnapshotPayload, "activeTurn" | "nextTurnPending"> {
  if (agent.turn.phase === "idle") return { activeTurn: null };
  if (agent.turn.phase === "pending_next") return { activeTurn: null, nextTurnPending: true };
  if (agent.turn.turnId === null) return {};
  return {
    activeTurn: {
      turnId: agent.turn.turnId,
      startedAt: agent.turn.startedAt?.toISOString() ?? null,
    },
  };
}

export function derivePendingPermissionKey(
  agentId: string,
  request: AgentPermissionRequest,
): string {
  const fallbackId =
    request.id ||
    (typeof request.metadata?.id === "string" ? request.metadata.id : undefined) ||
    request.name ||
    request.title ||
    `${request.kind}:${JSON.stringify(request.input ?? request.metadata ?? {})}`;

  return `${agentId}:${fallbackId}`;
}

function pickCacheAutoCompact(source: { cacheAutoCompact?: boolean; cacheWarmMaxPings?: number }): {
  cacheAutoCompact?: boolean;
  cacheWarmMaxPings?: number;
} {
  return {
    ...(source.cacheAutoCompact === undefined ? {} : { cacheAutoCompact: source.cacheAutoCompact }),
    ...(source.cacheWarmMaxPings === undefined
      ? {}
      : { cacheWarmMaxPings: source.cacheWarmMaxPings }),
  };
}

function pickGatewayAccounts(source: { gatewayAccounts?: GatewayAccountChange[] }): {
  gatewayAccounts?: GatewayAccountChange[];
} {
  return source.gatewayAccounts?.length ? { gatewayAccounts: source.gatewayAccounts } : {};
}

function pickWarmUpCost(source: { warmUpCostUsd?: number }): { warmUpCostUsd?: number } {
  return source.warmUpCostUsd === undefined ? {} : { warmUpCostUsd: source.warmUpCostUsd };
}

/** Live only, like runtimeActive: the daemon checks the account again after a restart. */
function pickCacheWarmPause(source: { cacheWarmPause?: AgentCacheWarmPause }): {
  cacheWarmPause?: AgentCacheWarmPause;
} {
  return source.cacheWarmPause ? { cacheWarmPause: source.cacheWarmPause } : {};
}

/** Live only, like cacheWarmPause: a restarted daemon re-checks the account before it says so. */
function pickWakeUpHold(source: { wakeUpHold?: AgentWakeUpHold }): {
  wakeUpHold?: AgentWakeUpHold;
} {
  return source.wakeUpHold ? { wakeUpHold: source.wakeUpHold } : {};
}

/** Live only: never restored from the replica cache, where it would be stale. */
function pickRuntimeActive(source: { runtimeActive?: boolean }): { runtimeActive?: boolean } {
  return source.runtimeActive === undefined ? {} : { runtimeActive: source.runtimeActive };
}

function pickAgentRuntimeExtras(
  agent: Agent,
): Pick<
  AgentSnapshotPayload,
  | "runtimeInfo"
  | "usageScopeKey"
  | "lastUsage"
  | "sessionMetrics"
  | "lastError"
  | "rateLimitCooldown"
> {
  return {
    ...(agent.runtimeInfo ? { runtimeInfo: agent.runtimeInfo } : {}),
    ...(agent.usageScopeKey ? { usageScopeKey: agent.usageScopeKey } : {}),
    ...(agent.lastUsage ? { lastUsage: agent.lastUsage } : {}),
    ...(agent.sessionMetrics ? { sessionMetrics: agent.sessionMetrics } : {}),
    ...(agent.lastError ? { lastError: agent.lastError } : {}),
    ...(agent.rateLimitCooldown ? { rateLimitCooldown: agent.rateLimitCooldown } : {}),
  };
}

export function projectAgentSnapshot(agent: Agent): AgentSnapshotPayload {
  return {
    id: agent.id,
    provider: agent.provider,
    cwd: agent.cwd,
    ...(agent.workspaceId ? { workspaceId: agent.workspaceId } : {}),
    model: agent.model,
    ...(agent.options ? { options: agent.options } : {}),
    ...(agent.controls ? { controls: agent.controls } : {}),
    thinkingOptionId: agent.thinkingOptionId ?? null,
    createdAt: agent.createdAt.toISOString(),
    updatedAt: agent.updatedAt.toISOString(),
    lastUserMessageAt: agent.lastUserMessageAt?.toISOString() ?? null,
    ...(agent.lastResponseAt ? { lastResponseAt: agent.lastResponseAt.toISOString() } : {}),
    ...(agent.consecutiveWarmPings !== undefined
      ? { consecutiveWarmPings: agent.consecutiveWarmPings }
      : {}),
    ...(agent.totalWarmPings !== undefined ? { totalWarmPings: agent.totalWarmPings } : {}),
    ...pickWarmUpCost(agent),
    ...(agent.promptCache ? { promptCache: agent.promptCache } : {}),
    ...pickGatewayAccounts(agent),
    ...pickCacheAutoCompact(agent),
    ...pickRuntimeActive(agent),
    ...pickCacheWarmPause(agent),
    ...pickWakeUpHold(agent),
    status: agent.status,
    backgroundWork: agent.backgroundWork,
    waitingOn: agent.waitingOn,
    ...projectActiveTurn(agent),
    capabilities: agent.capabilities,
    currentModeId: agent.currentModeId,
    availableModes: agent.availableModes,
    pendingPermissions: agent.pendingPermissions,
    persistence: agent.persistence,
    ...pickAgentRuntimeExtras(agent),
    title: agent.title,
    labels: agent.labels,
    ...(agent.metadata ? { metadata: agent.metadata } : {}),
    requiresAttention: agent.requiresAttention ?? false,
    attentionReason: agent.attentionReason ?? null,
    attentionTimestamp: agent.attentionTimestamp?.toISOString() ?? null,
    archivedAt: agent.archivedAt?.toISOString() ?? null,
    ...(agent.background ? { background: true } : {}),
  };
}

export function normalizeAgentSnapshot(snapshot: AgentSnapshotPayload, serverId: string) {
  const createdAt = new Date(snapshot.createdAt);
  const updatedAt = new Date(snapshot.updatedAt);
  const lastUserMessageAt = snapshot.lastUserMessageAt
    ? new Date(snapshot.lastUserMessageAt)
    : null;
  const lastResponseAt = snapshot.lastResponseAt ? new Date(snapshot.lastResponseAt) : null;
  const attentionTimestamp = snapshot.attentionTimestamp
    ? new Date(snapshot.attentionTimestamp)
    : null;
  const archivedAt = snapshot.archivedAt ? new Date(snapshot.archivedAt) : null;
  const parent = getParentAddressFromLabels(snapshot.labels, serverId);
  const parentAgentId = parent?.serverId === serverId ? parent.agentId : null;
  // COMPAT(agentTurnIdentity): added in v0.2.6, remove after 2027-01-31 once daemon floor >= v0.2.6.
  // Old daemons expose only status. Normalize that legacy signal once so the rest
  // of the app consumes one activity shape.
  const turn = normalizeTurn(snapshot, lastUserMessageAt);

  return {
    serverId,
    id: snapshot.id,
    provider: snapshot.provider,
    status: snapshot.status,
    backgroundWork: snapshot.backgroundWork,
    waitingOn: snapshot.waitingOn,
    turn,
    createdAt,
    updatedAt,
    lastUserMessageAt,
    lastResponseAt,
    consecutiveWarmPings: snapshot.consecutiveWarmPings ?? 0,
    totalWarmPings: snapshot.totalWarmPings ?? 0,
    ...pickWarmUpCost(snapshot),
    ...(snapshot.promptCache ? { promptCache: snapshot.promptCache } : {}),
    ...pickGatewayAccounts(snapshot),
    ...pickCacheAutoCompact(snapshot),
    ...pickRuntimeActive(snapshot),
    ...pickCacheWarmPause(snapshot),
    ...pickWakeUpHold(snapshot),
    lastActivityAt: updatedAt,
    capabilities: snapshot.capabilities,
    currentModeId: snapshot.currentModeId,
    availableModes: snapshot.availableModes ?? [],
    pendingPermissions: snapshot.pendingPermissions ?? [],
    persistence: snapshot.persistence ?? null,
    runtimeInfo: snapshot.runtimeInfo,
    usageScopeKey: snapshot.usageScopeKey,
    lastUsage: snapshot.lastUsage,
    sessionMetrics: snapshot.sessionMetrics,
    lastError: snapshot.lastError ?? null,
    title: snapshot.title ?? null,
    cwd: snapshot.cwd,
    workspaceId: snapshot.workspaceId,
    model: snapshot.model ?? null,
    options: snapshot.options,
    controls: snapshot.controls,
    thinkingOptionId: snapshot.thinkingOptionId ?? null,
    requiresAttention: snapshot.requiresAttention ?? false,
    attentionReason: snapshot.attentionReason ?? null,
    attentionTimestamp,
    archivedAt,
    background: snapshot.background === true,
    parentAgentId,
    labels: snapshot.labels,
    metadata: snapshot.metadata,
    rateLimitCooldown: snapshot.rateLimitCooldown ?? null,
  };
}
