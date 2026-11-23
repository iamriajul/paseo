import { isSideQuestionAgent } from "@getpaseo/protocol/agent-labels";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import { useTranslation } from "react-i18next";
import { i18n } from "@/i18n/i18next";
import { useProviderIcon } from "@/components/provider-icons";
import type { PanelDescriptor } from "@/panels/panel-registry";
import { resolveAgentLabel } from "@/panels/tab-labels";
import { useSessionStore, selectAgentTurnPresentation, type Agent } from "@/stores/session-store";
import { countedBackgroundWork } from "@getpaseo/protocol/agent-state-bucket";
import { useIsRateLimitCooldownActive } from "@/rate-limit-cooldown/use-rate-limit-cooldown";
import { deriveSidebarStateBucket } from "@/utils/sidebar-agent-state";

export { resolveAgentLabel };

function formatProviderLabel(provider: Agent["provider"]): string {
  if (!provider) {
    return "Agent";
  }
  return provider
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

type SessionAgents = ReturnType<typeof useSessionStore.getState>["sessions"][string];

function findAgent(session: SessionAgents | undefined, agentId: string): Agent | null {
  return session?.agents?.get(agentId) ?? session?.agentDetails?.get(agentId) ?? null;
}

export function useAgentDescriptor(
  target: { kind: "agent"; agentId: string },
  context: { serverId: string },
): PanelDescriptor {
  useTranslation();
  const descriptorState = useSessionStore(
    useShallow((state) => {
      const session = state.sessions[context.serverId];
      const agent = findAgent(session, target.agentId);
      return {
        provider: agent?.provider ?? "codex",
        title: agent?.title ?? null,
        isSideQuestion: isSideQuestionAgent({ labels: agent?.labels }),
        status: agent?.status ?? null,
        backgroundWork: agent?.backgroundWork,
        waitingOn: agent?.waitingOn,
        pendingPermissionCount: agent?.pendingPermissions.length ?? 0,
        requiresAttention: agent?.requiresAttention ?? false,
        attentionReason: agent?.attentionReason ?? null,
        isTurnActive: selectAgentTurnPresentation(session, target.agentId).isActive,
      };
    }),
  );
  const rateLimitCooldown = useSessionStore((state) => {
    const session = state.sessions[context.serverId];
    const agent =
      session?.agents?.get(target.agentId) ?? session?.agentDetails?.get(target.agentId);
    return agent?.rateLimitCooldown ?? null;
  });
  const { t } = useTranslation();
  const icon = useProviderIcon(descriptorState.provider, context.serverId);
  const isCooldown = useIsRateLimitCooldownActive(rateLimitCooldown);
  const { isSideQuestion, ...rest } = descriptorState;
  return buildAgentDescriptor({
    ...rest,
    // A side question has no title until its first question names it.
    title: rest.title ?? (isSideQuestion ? t("sideQuestion.title") : null),
    icon,
    cooldownTitle: isCooldown ? t("rateLimitCooldown.title") : null,
  });
}

/**
 * What a waiting agent waits on. It counts its own running background work plus the agents it
 * awaits, so with none of the first running, it is waiting on agents.
 */
function describeWaiting(backgroundWork: Agent["backgroundWork"]): string {
  return countedBackgroundWork(backgroundWork) > 0
    ? i18n.t("message.backgroundWork.running")
    : i18n.t("message.waitingOnAgents");
}

export function buildAgentDescriptor(input: {
  provider: Agent["provider"];
  title: string | null;
  status: Agent["status"] | null;
  backgroundWork?: Agent["backgroundWork"];
  waitingOn?: Agent["waitingOn"];
  pendingPermissionCount: number;
  requiresAttention: boolean;
  attentionReason: Agent["attentionReason"];
  isTurnActive: boolean;
  icon: PanelDescriptor["icon"];
  /** Set while a rate-limit cooldown is active; the tab reads as waiting on the cooldown. */
  cooldownTitle?: string | null;
}): PanelDescriptor {
  const provider = input.provider;
  const label = resolveAgentLabel(input.title);
  const providerLabel = formatProviderLabel(provider);
  const cooldownTitle = input.cooldownTitle ?? null;
  const statusBucket = input.status
    ? deriveSidebarStateBucket({
        status: input.isTurnActive ? "running" : input.status,
        backgroundWork: input.backgroundWork,
        waitingOn: input.waitingOn,
        pendingPermissionCount: input.pendingPermissionCount,
        requiresAttention: input.requiresAttention || cooldownTitle !== null,
        attentionReason: cooldownTitle ? null : input.attentionReason,
      })
    : null;

  return {
    label: label ?? "",
    subtitle:
      cooldownTitle ?? (statusBucket === "waiting" ? describeWaiting(input.backgroundWork) : `${providerLabel} agent`),
    tooltip: cooldownTitle
      ? `${label ?? providerLabel} · ${cooldownTitle}`
      : (label ?? `${providerLabel} agent`),
    titleState: label ? "ready" : "loading",
    icon: input.icon,
    statusBucket,
  };
}
