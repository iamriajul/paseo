import { useTranslation } from "react-i18next";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import { ScrollView, Text, View } from "react-native";
import { router, type Href } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import Plus from "lucide-react-native/icons/plus";
import Search from "lucide-react-native/icons/search";
import { StyleSheet } from "react-native-unistyles";
import { FormTextInput } from "@/components/ui/form-field";
import { MenuHeader } from "@/components/headers/menu-header";
import { ExternalLink } from "@/components/ui/external-link";
import { HostFilter } from "@/components/hosts/host-filter";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker";
import { ScheduleFormSheet } from "@/components/schedules/schedule-form-sheet";
import { SchedulesTable, type ScheduleRowView } from "@/components/schedules/schedules-table";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { useProjects } from "@/hooks/use-projects";
import {
  useSchedules,
  type AggregateLoadState,
  type AggregatedSchedule,
  type ScheduleHostWarning,
} from "@/hooks/use-schedules";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import {
  resolveSchedule,
  type ScheduleBucket,
  type ScheduleTargetAgent,
} from "@/schedules/schedule-derivation";
import { resolveSchedulesScreenBodyState } from "./schedules-screen-state";
import {
  buildProjectNameByCwd,
  buildScheduleProjectTargets,
} from "@/schedules/schedule-project-targets";
import { filterScheduleRowsBySearchQuery } from "@/utils/schedule-list-search";
import { buildSchedulesRoute } from "@/utils/host-routes";
import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";

type FormState =
  | { mode: "closed" }
  | { mode: "create" }
  | { mode: "edit"; serverId: string; schedule: ScheduleSummary };

const EMPTY_SCHEDULES: AggregatedSchedule[] = [];

export interface SchedulesScreenProps {
  initialServerId?: string;
  initialScheduleId?: string;
}

export function SchedulesScreen({
  initialServerId,
  initialScheduleId,
}: SchedulesScreenProps = {}): ReactElement {
  const isFocused = useIsFocused();

  if (!isFocused) {
    return <View style={styles.container} />;
  }

  return (
    <SchedulesScreenContent
      initialServerId={initialServerId}
      initialScheduleId={initialScheduleId}
    />
  );
}

function SchedulesScreenContent({
  initialServerId,
  initialScheduleId,
}: SchedulesScreenProps): ReactElement {
  const { t } = useTranslation();
  const { loadState, hostWarnings, isError, refetch } = useSchedules();
  const schedules = loadState.status === "loaded" ? loadState.data : EMPTY_SCHEDULES;
  const { agents } = useAggregatedAgents({ includeArchived: true });
  const { projects } = useProjects();
  const hosts = useHosts();
  const runtime = getHostRuntimeStore();
  const runtimeVersion = useSyncExternalStore(
    (onStoreChange) => runtime.subscribeAll(onStoreChange),
    () => runtime.getVersion(),
    () => runtime.getVersion(),
  );

  // Per-host agent-directory readiness from the runtime, not the aggregate agent
  // flag: the aggregate `isInitialLoad` flips false as soon as *any* host has
  // agents, so a still-loading host would falsely mark its agent-target
  // schedules "gone". `hasEverLoadedAgentDirectory` is true only once that
  // host's directory has loaded at least once.
  const agentDirReadyHosts = useMemo(() => {
    void runtimeVersion;
    const ready = new Set<string>();
    for (const host of hosts) {
      if (runtime.getSnapshot(host.serverId)?.hasEverLoadedAgentDirectory) {
        ready.add(host.serverId);
      }
    }
    return ready;
  }, [hosts, runtime, runtimeVersion]);

  const [form, setForm] = useState<FormState>({ mode: "closed" });
  const [selectedHost, setSelectedHost] = useState(ALL_HOSTS_OPTION_ID);
  const [statusFilter, setStatusFilter] = useState<ScheduleBucket>("runnable");
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    if (
      selectedHost !== ALL_HOSTS_OPTION_ID &&
      !hosts.some((host) => host.serverId === selectedHost)
    ) {
      setSelectedHost(ALL_HOSTS_OPTION_ID);
    }
  }, [hosts, selectedHost]);

  const openCreate = useCallback(() => setForm({ mode: "create" }), []);
  const openEdit = useCallback((schedule: AggregatedSchedule) => {
    setForm({ mode: "edit", serverId: schedule.serverId, schedule });
  }, []);
  const closeForm = useCallback(() => {
    setForm({ mode: "closed" });
    if (initialScheduleId || initialServerId) {
      router.replace(buildSchedulesRoute() as Href);
    }
  }, [initialScheduleId, initialServerId]);

  const agentsByKey = useMemo(() => {
    const map = new Map<string, ScheduleTargetAgent>();
    for (const agent of agents) {
      map.set(`${agent.serverId}:${agent.id}`, { title: agent.title, provider: agent.provider });
    }
    return map;
  }, [agents]);

  const projectNameByCwd = useMemo(
    () => buildProjectNameByCwd(buildScheduleProjectTargets(projects)),
    [projects],
  );

  // Resolve every schedule's derived state and target line once, then partition
  // by the host and status filters. Sorted newest-first for a stable order
  // across hosts.
  const resolvedRows = useMemo(() => {
    const now = Date.now();
    return schedules.map((schedule) => ({
      schedule,
      resolved: resolveSchedule({
        schedule,
        serverId: schedule.serverId,
        now,
        agentsByKey,
        projectNameByCwd,
        agentDataLoaded: agentDirReadyHosts.has(schedule.serverId),
        t,
      }),
    }));
  }, [schedules, agentsByKey, projectNameByCwd, agentDirReadyHosts, t]);

  const hostFilteredRows = useMemo<ScheduleRowView[]>(() => {
    const singleHost = hosts.length <= 1;
    return resolvedRows
      .filter(
        ({ schedule, resolved }) =>
          (selectedHost === ALL_HOSTS_OPTION_ID || schedule.serverId === selectedHost) &&
          resolved.bucket === statusFilter,
      )
      .sort((a, b) => Date.parse(b.schedule.createdAt) - Date.parse(a.schedule.createdAt))
      .map(({ schedule, resolved }) => ({
        schedule,
        targetLabel: resolved.target.label,
        provider: resolved.target.provider,
        state: resolved.state,
        serverName: schedule.serverName,
        singleHost,
      }));
  }, [resolvedRows, selectedHost, statusFilter, hosts.length]);

  const visibleRows = useMemo(
    () => filterScheduleRowsBySearchQuery(hostFilteredRows, searchQuery),
    [hostFilteredRows, searchQuery],
  );

  const handledInitialScheduleRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialScheduleId) {
      handledInitialScheduleRef.current = null;
      return;
    }
    if (loadState.status !== "loaded" || handledInitialScheduleRef.current === initialScheduleId) {
      return;
    }
    const matched = resolvedRows.find(
      ({ schedule }) =>
        schedule.id === initialScheduleId &&
        (!initialServerId || schedule.serverId === initialServerId),
    );
    if (matched) {
      handledInitialScheduleRef.current = initialScheduleId;
      if (matched.resolved.bucket !== statusFilter) {
        setStatusFilter(matched.resolved.bucket);
      }
      openEdit(matched.schedule);
    }
  }, [initialScheduleId, initialServerId, loadState.status, openEdit, resolvedRows, statusFilter]);

  const showLoadError = isError && loadState.status !== "loaded";
  const showHostFilter = hosts.length > 1;

  return (
    <View style={styles.container}>
      <MenuHeader title={t("schedules.title")} />
      <SchedulesScreenBody
        rows={visibleRows}
        hostFilteredRowCount={hostFilteredRows.length}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        loadState={loadState}
        hostWarnings={hostWarnings}
        showLoadError={showLoadError}
        statusFilter={statusFilter}
        onStatusFilterChange={setStatusFilter}
        showHostFilter={showHostFilter}
        hosts={hosts}
        selectedHost={selectedHost}
        onSelectHost={setSelectedHost}
        onRetry={refetch}
        onCreate={openCreate}
        onEdit={openEdit}
      />
      <ScheduleFormSheet
        serverId={form.mode === "edit" ? form.serverId : undefined}
        visible={form.mode === "create" || form.mode === "edit"}
        onClose={closeForm}
        mode={form.mode === "edit" ? "edit" : "create"}
        schedule={form.mode === "edit" ? form.schedule : undefined}
      />
    </View>
  );
}

function SchedulesScreenBody({
  rows,
  hostFilteredRowCount,
  searchQuery,
  onSearchQueryChange,
  loadState,
  hostWarnings,
  showLoadError,
  statusFilter,
  onStatusFilterChange,
  showHostFilter,
  hosts,
  selectedHost,
  onSelectHost,
  onRetry,
  onCreate,
  onEdit,
}: {
  rows: ScheduleRowView[];
  hostFilteredRowCount: number;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  loadState: AggregateLoadState<AggregatedSchedule>;
  hostWarnings: ScheduleHostWarning[];
  showLoadError: boolean;
  statusFilter: ScheduleBucket;
  onStatusFilterChange: (value: ScheduleBucket) => void;
  showHostFilter: boolean;
  hosts: ReturnType<typeof useHosts>;
  selectedHost: string;
  onSelectHost: (serverId: string) => void;
  onRetry: () => void;
  onCreate: () => void;
  onEdit: (schedule: AggregatedSchedule) => void;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const statusOptions = useMemo<{ value: ScheduleBucket; label: string; testID: string }[]>(
    () => [
      { value: "runnable", label: t("schedules.active"), testID: "schedules-filter-active" },
      { value: "ended", label: t("schedules.ended"), testID: "schedules-filter-ended" },
    ],
    [t],
  );
  const bodyState = resolveSchedulesScreenBodyState({ loadState, showLoadError });
  const hasSearchQuery = searchQuery.trim().length > 0;

  if (bodyState.kind === "loading") {
    return (
      <View style={styles.centered}>
        <LoadingSpinner size="large" color={styles.spinner.color} />
      </View>
    );
  }

  if (bodyState.kind === "load-error") {
    return (
      <View style={styles.centered}>
        <Text style={styles.message}>{t("schedules.loadFailed")}</Text>
        <Button variant="ghost" onPress={onRetry} testID="schedules-retry">
          {t("schedules.retry")}
        </Button>
      </View>
    );
  }

  if (bodyState.kind === "empty") {
    return (
      <View style={styles.centered}>
        {hostWarnings.length > 0 ? <ScheduleHostWarningsBanner warnings={hostWarnings} /> : null}
        <SchedulesEmptyState onCreate={onCreate} testID="schedules-empty" />
      </View>
    );
  }

  let schedulesContent: ReactElement;
  if (rows.length > 0) {
    schedulesContent = <SchedulesTable rows={rows} onEditSchedule={onEdit} />;
  } else if (hasSearchQuery && hostFilteredRowCount > 0) {
    schedulesContent = <SchedulesSearchEmptyState />;
  } else if (statusFilter === "ended") {
    schedulesContent = <SchedulesEndedEmptyState />;
  } else {
    schedulesContent = (
      <View
        style={[
          styles.filterEmpty,
          isCompact ? styles.horizontalGutterCompact : styles.horizontalGutterWide,
        ]}
      >
        <SchedulesEmptyState onCreate={onCreate} testID="schedules-empty" />
      </View>
    );
  }

  return (
    <View style={styles.body}>
      <View
        style={[
          styles.filterRow,
          isCompact ? styles.horizontalGutterCompact : styles.horizontalGutterWide,
        ]}
      >
        <View style={styles.filterRowControls}>
          {showHostFilter ? (
            <HostFilter
              hosts={hosts}
              selectedHost={selectedHost}
              onSelectHost={onSelectHost}
              triggerTestID="schedules-host-filter-trigger"
            />
          ) : null}
          <SegmentedControl
            value={statusFilter}
            onValueChange={onStatusFilterChange}
            options={statusOptions}
            testID="schedules-status-filter"
          />
        </View>
        <Button variant="outline" leftIcon={Plus} onPress={onCreate} testID="schedules-new">
          {t("schedules.new")}
        </Button>
      </View>
      <View style={[styles.searchRow, isCompact && styles.searchRowCompact]}>
        <SchedulesSearchField value={searchQuery} onChangeText={onSearchQueryChange} />
      </View>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        testID="schedules-list"
      >
        {hostWarnings.length > 0 ? <ScheduleHostWarningsBanner warnings={hostWarnings} /> : null}
        {schedulesContent}
      </ScrollView>
    </View>
  );
}

function SchedulesSearchField({
  onChangeText,
}: {
  value: string;
  onChangeText: (value: string) => void;
}): ReactElement {
  return (
    <View style={styles.searchField}>
      <Search size={16} color={styles.searchIcon.color} />
      <FormTextInput
        onChangeText={onChangeText}
        placeholder="Search schedules..."
        style={styles.searchInput}
        autoCapitalize="none"
        autoCorrect={false}
        testID="schedules-search"
      />
    </View>
  );
}

function SchedulesSearchEmptyState(): ReactElement {
  return (
    <View style={styles.filterEmpty}>
      <View style={styles.endedEmptyState}>
        <CalendarClock size={styles.emptyIcon.width} color={styles.emptyIcon.color} />
        <Text style={styles.emptyTitle}>No matching schedules</Text>
        <Text style={styles.emptyDescription}>Try a different search.</Text>
      </View>
    </View>
  );
}

function SchedulesEmptyState({
  onCreate,
  testID,
}: {
  onCreate: () => void;
  testID?: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.emptyState} testID={testID}>
      <CalendarClock size={styles.emptyIcon.width} color={styles.emptyIcon.color} />
      <View style={styles.emptyTextStack}>
        <Text style={styles.emptyTitle}>{t("schedules.empty")}</Text>
        <Text style={styles.emptyDescription}>{t("schedules.emptyHint")}</Text>
        <ExternalLink href="https://paseo.sh/docs/schedules" label={t("schedules.docs")} />
      </View>
      <Button variant="outline" leftIcon={Plus} onPress={onCreate} testID="schedules-empty-new">
        {t("schedules.new")}
      </Button>
    </View>
  );
}

function SchedulesEndedEmptyState(): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  return (
    <View
      style={[
        styles.filterEmpty,
        isCompact ? styles.horizontalGutterCompact : styles.horizontalGutterWide,
      ]}
    >
      <View style={styles.endedEmptyState}>
        <CalendarClock size={styles.emptyIcon.width} color={styles.emptyIcon.color} />
        <Text style={styles.emptyTitle}>{t("schedules.noEnded")}</Text>
      </View>
    </View>
  );
}

function ScheduleHostWarningsBanner({
  warnings,
}: {
  warnings: ScheduleHostWarning[];
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  return (
    <View style={isCompact ? styles.horizontalGutterCompact : styles.horizontalGutterWide}>
      <View style={styles.errorsBanner} testID="schedules-host-errors">
        {warnings.map((warning) => (
          <Text key={warning.serverId} style={styles.errorsBannerText}>
            {`${warning.serverName}: ${warning.reason === "connecting" ? t("schedules.connecting") : t("schedules.hostLoadFailed")}`}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  body: {
    flex: 1,
    minHeight: 0,
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: theme.spacing[6],
    padding: theme.spacing[6],
  },
  horizontalGutterCompact: {
    paddingHorizontal: theme.spacing[3],
  },
  horizontalGutterWide: {
    paddingHorizontal: theme.spacing[6],
  },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: theme.spacing[3],
    paddingTop: theme.spacing[4],
  },
  filterRowControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
    flexShrink: 1,
    flexWrap: "wrap",
  },
  searchRow: {
    paddingHorizontal: theme.spacing[6],
    paddingTop: theme.spacing[3],
  },
  searchRowCompact: { paddingHorizontal: theme.spacing[3] },
  searchField: {
    minHeight: 40,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[3],
    backgroundColor: theme.colors.surface0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  searchIcon: {
    color: theme.colors.foregroundMuted,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 38,
    paddingVertical: theme.spacing[2],
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    flexGrow: 1,
    gap: theme.spacing[3],
    paddingTop: theme.spacing[4],
    paddingBottom: theme.spacing[6],
  },
  errorsBanner: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[1],
  },
  errorsBannerText: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
  filterEmpty: {
    flexGrow: 1,
    paddingVertical: theme.spacing[6],
    alignItems: "center",
    justifyContent: "center",
  },
  emptyState: {
    alignItems: "center",
    gap: theme.spacing[4],
    maxWidth: 420,
    width: "100%",
  },
  endedEmptyState: {
    alignItems: "center",
    gap: theme.spacing[3],
  },
  emptyTextStack: {
    alignItems: "center",
    gap: theme.spacing[2],
  },
  emptyTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    textAlign: "center",
  },
  emptyDescription: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  message: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  // Static color holder read by the spinner; keeps the muted token without
  // useUnistyles (banned in new code).
  spinner: {
    color: theme.colors.foregroundMuted,
  },
  emptyIcon: {
    color: theme.colors.foregroundMuted,
    width: theme.iconSize.lg,
  },
}));
