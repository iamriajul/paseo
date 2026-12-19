import Trash from "lucide-react-native/icons/trash";
import { ScheduleFormSheet } from "@/components/schedules/schedule-form-sheet";
import { useHeartbeatActions } from "@/heartbeats/use-heartbeat-actions";
import { selectPaseoHeartbeatRows } from "@/heartbeats/select";
import { router } from "expo-router";
import Pause from "lucide-react-native/icons/pause";
import Play from "lucide-react-native/icons/play";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import type { TFunction } from "i18next";
import { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ComposerTrackActions, ComposerTrackPill, ComposerTrackRow } from "@/composer/tracks";
import { mutedIconColorMapping } from "@/components/ui/icon-button-chrome";
import { ToolbarButton, paneContentToolbarIconSize } from "@/components/ui/pane-content-toolbar";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useScheduleMutations } from "@/hooks/use-schedule-mutations";
import { useHostSchedules } from "@/hooks/use-schedules";
import { buildSchedulesRoute } from "@/utils/host-routes";
import { formatCadence, resolveScheduleTitle } from "@/utils/schedule-format";
import {
  formatHeartbeatRunTime,
  selectAgentHeartbeats,
  summarizeAgentHeartbeats,
  type AgentHeartbeatsSummary,
} from "./agent-heartbeats";
import type { AggregatedSchedule } from "./aggregated-schedules";

const ThemedTrash = withUnistyles(Trash);
const ThemedPause = withUnistyles(Pause);
const ThemedPlay = withUnistyles(Play);
const ThemedRotateCw = withUnistyles(RotateCw);

/**
 * The agent's heartbeats, beside its other tracks. A heartbeat sends the agent a prompt at a set
 * time; between runs the agent is idle and can be talked to, so this pill carries no running or
 * waiting mark, only when the next run is.
 */
export function AgentHeartbeatsTrack({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const { loadState } = useHostSchedules(serverId);
  const heartbeats = useMemo(
    () =>
      loadState.status === "loaded"
        ? selectAgentHeartbeats(loadState.data, { serverId, agentId })
        : [],
    [agentId, loadState, serverId],
  );
  const [editing, setEditing] = useState<AggregatedSchedule | null>(null);
  const closeEditor = useCallback(() => setEditing(null), []);
  const { deleteHeartbeat, pendingIds } = useHeartbeatActions({ serverId, parentAgentId: agentId });
  const remove = useCallback(
    (schedule: AggregatedSchedule) => {
      const [row] = selectPaseoHeartbeatRows({ serverId, agentId, schedules: [schedule] });
      if (row) deleteHeartbeat(row);
    },
    [serverId, agentId, deleteHeartbeat],
  );
  const openSchedules = useCallback(() => router.push(buildSchedulesRoute()), []);

  if (heartbeats.length === 0) return null;

  return (
    <>
      <ComposerTrackPill
        testID="agent-heartbeats"
        panelTitle={t("message.agentHeartbeats.title")}
        segments={[{ bucket: null, text: pillText(t, summarizeAgentHeartbeats(heartbeats)) }]}
      >
        <ComposerTrackActions>
          <ComposerTrackRow onPress={openSchedules} testID="agent-heartbeats-manage">
            <Text style={styles.title} numberOfLines={1}>
              {t("message.agentHeartbeats.manage")}
            </Text>
          </ComposerTrackRow>
        </ComposerTrackActions>
        {heartbeats.map((heartbeat) => (
          <HeartbeatRow
            key={heartbeat.id}
            heartbeat={heartbeat}
            onEdit={setEditing}
            onDelete={remove}
            deleting={pendingIds.has(heartbeat.id)}
          />
        ))}
      </ComposerTrackPill>
      {editing ? (
        <ScheduleFormSheet
          mode="edit"
          visible
          serverId={serverId}
          schedule={editing}
          onClose={closeEditor}
        />
      ) : null}
    </>
  );
}

function pillText(t: TFunction, { count, paused, nextRunAt }: AgentHeartbeatsSummary): string {
  const counted =
    count === 1
      ? t("message.agentHeartbeats.pillOne")
      : t("message.agentHeartbeats.pillMany", { count });
  const when = whenText(t, paused, nextRunAt);
  return when ? `${counted} · ${when}` : counted;
}

/** Nothing for a heartbeat that was just resumed and has no next run time yet. */
function whenText(t: TFunction, paused: boolean, nextRunAt: string | null): string | null {
  if (paused) return t("message.agentHeartbeats.paused");
  if (!nextRunAt) return null;
  return t("message.agentHeartbeats.next", {
    time: formatHeartbeatRunTime(new Date(nextRunAt)),
  });
}

function HeartbeatRow({
  heartbeat,
  onEdit,
  onDelete,
  deleting,
}: {
  heartbeat: AggregatedSchedule;
  onEdit(schedule: AggregatedSchedule): void;
  onDelete(schedule: AggregatedSchedule): void;
  deleting: boolean;
}): ReactElement {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const { pauseSchedule, resumeSchedule, runScheduleNow, isPausing, isResuming, isRunningNow } =
    useScheduleMutations({ serverId: heartbeat.serverId });
  const paused = heartbeat.status === "paused";
  const title = resolveScheduleTitle(heartbeat);
  const facts = [formatCadence(heartbeat.cadence), whenText(t, paused, heartbeat.nextRunAt)]
    .filter(Boolean)
    .join(" · ");
  const edit = useCallback(() => onEdit(heartbeat), [onEdit, heartbeat]);
  const remove = useCallback(() => onDelete(heartbeat), [onDelete, heartbeat]);
  const runNow = useCallback(() => {
    void runScheduleNow(heartbeat.id);
  }, [runScheduleNow, heartbeat.id]);
  const togglePaused = useCallback(() => {
    void (paused ? resumeSchedule(heartbeat.id) : pauseSchedule(heartbeat.id));
  }, [pauseSchedule, paused, resumeSchedule, heartbeat.id]);
  const iconSize = paneContentToolbarIconSize(compact);
  const runLabel = t("message.agentHeartbeats.runNow");
  const toggleLabel = t(
    paused ? "message.agentHeartbeats.resume" : "message.agentHeartbeats.pause",
  );
  const ToggleIcon = paused ? ThemedPlay : ThemedPause;

  return (
    <ComposerTrackRow onPress={edit}>
      <View style={styles.text} testID={`agent-heartbeat-${heartbeat.id}`}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.facts} numberOfLines={1}>
          {facts}
        </Text>
      </View>
      <View style={styles.actions}>
        <HeartbeatAction
          name={runLabel}
          title={title}
          compact={compact}
          disabled={isRunningNow}
          onPress={runNow}
        >
          <ThemedRotateCw size={iconSize} uniProps={mutedIconColorMapping} />
        </HeartbeatAction>
        <HeartbeatAction
          name={toggleLabel}
          title={title}
          compact={compact}
          disabled={isPausing || isResuming}
          onPress={togglePaused}
        >
          <ToggleIcon size={iconSize} uniProps={mutedIconColorMapping} />
        </HeartbeatAction>
        <HeartbeatAction
          name={t("heartbeats.deleteTooltip")}
          title={title}
          compact={compact}
          disabled={deleting}
          onPress={remove}
        >
          <ThemedTrash size={iconSize} uniProps={mutedIconColorMapping} />
        </HeartbeatAction>
      </View>
    </ComposerTrackRow>
  );
}

/** An icon action whose tooltip names the action without repeating the row's title. */
function HeartbeatAction({
  name,
  title,
  compact,
  disabled,
  onPress,
  children,
}: {
  name: string;
  title: string;
  compact: boolean;
  disabled: boolean;
  onPress: () => void;
  children: ReactNode;
}): ReactElement {
  const tooltip = useMemo(() => <Text style={styles.tooltip}>{name}</Text>, [name]);
  return (
    <ToolbarButton
      label={`${name} ${title}`}
      tooltip={tooltip}
      tooltipSide="top"
      compact={compact}
      disabled={disabled}
      onPress={onPress}
    >
      {children}
    </ToolbarButton>
  );
}

const styles = StyleSheet.create((theme) => ({
  // `flexBasis: "auto"` so the panel measures itself by its labels, as the other tracks do.
  text: { flexGrow: 1, flexShrink: 1, flexBasis: "auto", minWidth: 0 },
  title: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  facts: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  actions: { flexDirection: "row", alignItems: "center", gap: theme.spacing[1] },
  tooltip: { fontSize: theme.fontSize.sm, color: theme.colors.foreground },
}));
