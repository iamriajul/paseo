import { memo, useCallback, useEffect, useState, type ReactElement } from "react";
import { usePaneContext } from "@/panels/pane-context";
import { useSessionStore } from "@/stores/session-store";
import { BackgroundTasksTrack } from "@/background-tasks/track";
import { useBackgroundTasksForParent } from "@/background-tasks/select";
import { refreshBackgroundTasks } from "@/background-tasks/store";
import { useStopBackgroundTask } from "@/background-tasks/use-stop-background-task";
import { HeartbeatsTrack } from "@/heartbeats/track";
import { useProviderHeartbeatRows, type HeartbeatRow } from "@/heartbeats/select";
import { refreshProviderHeartbeats } from "@/heartbeats/provider-store";
import { useHeartbeatActions } from "@/heartbeats/use-heartbeat-actions";
import { ProviderHeartbeatDetailSheet } from "@/heartbeats/provider-detail-sheet";
import { PromptCachePill } from "@/prompt-cache/prompt-cache-pill";
import { isPromptCacheTracked } from "@/prompt-cache/use-prompt-cache";

export const ForkAgentTracks = memo(function ForkAgentTracks({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}): ReactElement | null {
  const { openTab } = usePaneContext();
  const backgroundTaskRows = useBackgroundTasksForParent({
    serverId,
    parentAgentId: agentId,
  });
  const providerHeartbeatRows = useProviderHeartbeatRows({
    serverId,
    parentAgentId: agentId,
  });
  const {
    pauseHeartbeat,
    resumeHeartbeat,
    deleteHeartbeat,
    pendingIds: heartbeatPendingIds,
  } = useHeartbeatActions({ serverId, parentAgentId: agentId });
  const [providerHeartbeatDetail, setProviderHeartbeatDetail] = useState<Extract<
    HeartbeatRow,
    { kind: "provider" }
  > | null>(null);
  const supportsBackgroundTasks = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.backgroundTasks === true,
  );
  const supportsProviderHeartbeats = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.providerHeartbeats === true,
  );
  const sessionClient = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const { stopTask: stopBackgroundTask, stoppingTaskIds } = useStopBackgroundTask({
    serverId,
    parentAgentId: agentId,
  });

  const handleOpenBackgroundTask = useCallback(
    (taskId: string) => {
      openTab({ kind: "background_task", parentAgentId: agentId, taskId });
    },
    [agentId, openTab],
  );
  const handleOpenHeartbeat = useCallback((row: HeartbeatRow) => {
    if (row.kind === "provider") setProviderHeartbeatDetail(row);
  }, []);
  const closeProviderHeartbeatDetail = useCallback(() => {
    setProviderHeartbeatDetail(null);
  }, []);
  useEffect(() => {
    if (!sessionClient || !supportsBackgroundTasks) return;
    void refreshBackgroundTasks(sessionClient, serverId, agentId).catch(() => undefined);
  }, [agentId, serverId, sessionClient, supportsBackgroundTasks]);
  useEffect(() => {
    if (!sessionClient || !supportsProviderHeartbeats) return;
    void refreshProviderHeartbeats(sessionClient, serverId, agentId).catch(() => undefined);
  }, [agentId, serverId, sessionClient, supportsProviderHeartbeats]);

  const showsCachePill = useSessionStore((state) => {
    const session = state.sessions[serverId];
    return isPromptCacheTracked(
      session?.agents?.get(agentId) ?? session?.agentDetails?.get(agentId),
    );
  });

  if (!showsCachePill && providerHeartbeatRows.length === 0 && backgroundTaskRows.length === 0) {
    return null;
  }

  return (
    <>
      {showsCachePill ? <PromptCachePill serverId={serverId} agentId={agentId} /> : null}
      <HeartbeatsTrack
        rows={providerHeartbeatRows}
        onOpenRow={handleOpenHeartbeat}
        onPause={pauseHeartbeat}
        onResume={resumeHeartbeat}
        onDelete={deleteHeartbeat}
        pendingIds={heartbeatPendingIds}
      />
      {supportsBackgroundTasks ? (
        <BackgroundTasksTrack
          rows={backgroundTaskRows}
          onOpenTask={handleOpenBackgroundTask}
          onStopTask={stopBackgroundTask}
          stoppingTaskIds={stoppingTaskIds}
        />
      ) : null}
      <ProviderHeartbeatDetailSheet
        visible={providerHeartbeatDetail != null}
        row={providerHeartbeatDetail}
        onClose={closeProviderHeartbeatDetail}
      />
    </>
  );
});
