import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import ArrowUpToLine from "lucide-react-native/icons/arrow-up-to-line";
import Globe from "lucide-react-native/icons/globe";
import Monitor from "lucide-react-native/icons/monitor";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import SquareTerminal from "lucide-react-native/icons/square-terminal";
import Trash2 from "lucide-react-native/icons/trash";
import type { TFunction } from "i18next";
import { useIsFocused } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useTranslation } from "react-i18next";
import { Alert, Text, View } from "react-native";
import { StyleSheet, useUnistyles, withUnistyles } from "react-native-unistyles";
import type { TerminalProfile } from "@getpaseo/protocol/messages";
import {
  CACHE_EXPIRY_STOP_POLICIES,
  resolveCacheExpiryStopPolicy,
  type CacheExpiryStopPolicy,
  CACHE_WARM_MODES,
  resolveCacheWarmMode,
  resolveCacheAutoCompactMinTokens,
  resolveCacheMissLimit,
  DEFAULT_CACHE_MISS_LIMIT,
  type CacheWarmMode,
  CHILD_REPORT_EXPIRED_CACHE_POLICIES,
  resolveChildReportExpiredCachePolicy,
  type ChildReportExpiredCachePolicy,
} from "@getpaseo/protocol/agent-cache-warm";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useHostFeature } from "@/runtime/host-features";
import { formatTokenCount } from "@/components/context-window-meter.utils";
import { agentIdsWithVisibleMisses } from "@/prompt-cache/use-prompt-cache";
import {
  getTerminalProfileIcon,
  DEFAULT_TERMINAL_PROFILES,
} from "@getpaseo/protocol/terminal-profiles";
import { AgentProfilesPage, type AgentProfilesBeforeLeaveGuard } from "@/agent-profiles";
import { AgentSkillsSection } from "@/agent-skills";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { PageLayout } from "@/components/page-layout";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { FormTextInput } from "@/components/ui/form-field";
import { Alert as InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { StatusBadge, type StatusBadgeVariant } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import {
  ProfileDraft,
  TerminalProfileEditModal,
} from "@/screens/settings/terminal-profile-edit-modal";
import { LocalDaemonSection } from "@/desktop/components/desktop-updates-section";
import { ConnectedDevicesView } from "@/devices";
import { useActiveRefusalHost } from "@/hosts/host-refusal-sheet-state";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useIsLocalDaemon, useLocalDaemonServerId } from "@/hooks/use-is-local-daemon";
import { describeActiveConnection, type HostConnectionDisplay } from "@/hosts/connection-display";
import {
  getHostRuntimeStore,
  isHostRuntimeConnected,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
  useHostRuntimeSnapshot,
  useHosts,
} from "@/runtime/host-runtime";
import { ProviderList } from "@/provider-settings";
import { openProviderSettings } from "@/navigation/settings-navigation";
import { HostUsageSection } from "@/usage";
import { CliproxyapiUsageSection } from "@/gateway-quota/usage-section";
import { MetadataGenerationPage } from "@/screens/settings/metadata-generation-page";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import type { HostProfile } from "@/types/host-connection";
import { confirmDialog } from "@/utils/confirm-dialog";
import { isVersionMismatch } from "@/desktop/updates/desktop-updates";
import { resolveAppVersion } from "@/utils/app-version";
import { formatConnectionStatus, getConnectionStatusTone } from "@/utils/daemons";
import { HostRefusalAlert } from "@/hosts/host-refusal-alert";
import { ICON_SIZE } from "@/styles/theme";
import type { Theme } from "@/styles/theme";
import { useProviderIcon } from "@/components/provider-icons";
import { HostAgentToolsRow } from "./agent-tools-row";
import { ServerBrowserSettingsRow } from "@/server-browser/settings-row";
import { RestartRecoveryRow } from "./restart-recovery-card";
import { IdleRuntimeCleanupRow } from "./idle-runtime-cleanup-card";
import { restartDaemonFromSettings, updateDaemonFromSettings } from "./daemon-lifecycle";

const ThemedRestart = withUnistyles(RotateCw);
const ThemedUpdate = withUnistyles(ArrowUpToLine);
const lifecycleIconProps = (theme: Theme) => ({
  size: theme.iconSize.sm,
  color: theme.colors.foreground,
});
const restartIcon = <ThemedRestart uniProps={lifecycleIconProps} />;
const updateIcon = <ThemedUpdate uniProps={lifecycleIconProps} />;

const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedArrowDown = withUnistyles(ArrowDown);
const ThemedProfilePencil = withUnistyles(Pencil);
const ThemedTrash2 = withUnistyles(Trash2);
const ThemedProfileSquareTerminal = withUnistyles(SquareTerminal);
const ThemedPlus = withUnistyles(Plus);

interface DynamicProviderIconProps {
  iconKey: string;
  size: number;
  color?: string;
}

function DynamicProviderIcon({ iconKey, size, color = "" }: DynamicProviderIconProps) {
  const Icon = useProviderIcon(iconKey);
  return <Icon size={size} color={color} />;
}

const ThemedDynamicProviderIcon = withUnistyles(DynamicProviderIcon);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const destructiveColorMapping = (theme: Theme) => ({ color: theme.colors.destructive });

const moveUpIcon = <ThemedArrowUp size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const moveDownIcon = <ThemedArrowDown size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const editProfileIcon = <ThemedProfilePencil size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const removeProfileIcon = <ThemedTrash2 size={ICON_SIZE.sm} uniProps={destructiveColorMapping} />;
const addProfileIcon = <ThemedPlus size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;

function formatActiveConnectionBadge(
  display: HostConnectionDisplay | null,
  theme: ReturnType<typeof useUnistyles>["theme"],
  t: TFunction,
): { icon: React.ReactNode; text: string } | null {
  if (!display) return null;
  const { compact } = display;
  const color = theme.colors.foregroundMuted;
  switch (compact.kind) {
    case "relay":
      return {
        icon: <Globe size={theme.iconSize.sm} color={color} />,
        text: t("settings.host.badges.relay"),
      };
    case "ssh":
      return {
        icon: <Globe size={theme.iconSize.sm} color={color} />,
        text: t("settings.host.badges.remoteSsh"),
      };
    case "local":
      return {
        icon: <Monitor size={theme.iconSize.sm} color={color} />,
        text: t("settings.host.badges.local"),
      };
    case "tailscale":
    case "direct":
      return {
        icon: <Monitor size={theme.iconSize.sm} color={color} />,
        text: compact.endpoint,
      };
    case "routed":
      return {
        icon: <Monitor size={theme.iconSize.sm} color={color} />,
        text: t("settings.host.badges.routedVia", { origin: compact.endpoint }),
      };
  }
}

function formatDaemonVersionBadge(version: string | null): string | null {
  const trimmed = version?.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

function useHostProfile(serverId: string): HostProfile | null {
  const daemons = useHosts();
  return daemons.find((entry) => entry.serverId === serverId) ?? null;
}

function HostNotFound() {
  const { t } = useTranslation();
  return (
    <View>
      <View style={[settingsStyles.card, styles.emptyCard]}>
        <Text style={styles.emptyText}>{t("settings.host.notFound")}</Text>
      </View>
    </View>
  );
}

function HostStatusBadges({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const snapshot = useHostRuntimeSnapshot(serverId);
  const hosts = useHosts();
  const localServerId = useLocalDaemonServerId();
  const daemonVersion = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.version ?? null,
  );

  const connectionStatus = snapshot?.connectionStatus ?? "connecting";
  const activeConnection = snapshot?.activeConnection ?? null;
  const statusLabel = formatConnectionStatus(connectionStatus);
  const statusTone = getConnectionStatusTone(connectionStatus);
  let statusVariant: StatusBadgeVariant = "muted";
  let statusDotColor = theme.colors.foregroundMuted;
  if (statusTone === "success") {
    statusVariant = "success";
    statusDotColor = theme.colors.statusDotSuccess;
  } else if (statusTone === "warning") {
    statusVariant = "warning";
    statusDotColor = theme.colors.statusDotWarning;
  } else if (statusTone === "error") {
    statusVariant = "error";
    statusDotColor = theme.colors.statusDotDanger;
  }
  const connectionBadge = formatActiveConnectionBadge(
    activeConnection &&
      describeActiveConnection(activeConnection, {
        isLocalHost: serverId === localServerId,
        hosts,
      }),
    theme,
    t,
  );
  const versionBadgeText = formatDaemonVersionBadge(daemonVersion);
  const statusDotStyle = useMemo(
    () => [styles.statusDot, { backgroundColor: statusDotColor }],
    [statusDotColor],
  );
  const statusLeading = useMemo(() => <View style={statusDotStyle} />, [statusDotStyle]);

  return (
    <View style={styles.identityBadges} testID="host-page-identity">
      <StatusBadge label={statusLabel} variant={statusVariant} leading={statusLeading} />
      {connectionBadge ? (
        <View style={styles.badgePill}>
          {connectionBadge.icon}
          <Text style={styles.badgeText} numberOfLines={1}>
            {connectionBadge.text}
          </Text>
        </View>
      ) : null}
      {versionBadgeText ? (
        <View style={styles.badgePill}>
          <Text style={styles.badgeText} numberOfLines={1}>
            {versionBadgeText}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

export function HostConnectionError({ serverId }: { serverId: string }) {
  const isFocused = useIsFocused();
  useActiveRefusalHost(serverId, isFocused);
  const snapshot = useHostRuntimeSnapshot(serverId);
  const host = useHostProfile(serverId);
  const hostName = host?.label?.trim() || serverId;
  if (snapshot?.helloRejection) {
    return (
      <View style={styles.connectionError}>
        <HostRefusalAlert
          serverId={serverId}
          hostName={hostName}
          rejection={snapshot.helloRejection}
          testID="host-connection-error"
        />
      </View>
    );
  }
  const lastError = snapshot?.lastError ?? null;
  const connectionError =
    typeof lastError === "string" && lastError.trim().length > 0 ? lastError.trim() : null;
  if (!connectionError) return null;
  return (
    <View style={styles.connectionError}>
      <InlineAlert
        size="sm"
        variant="error"
        title={connectionError}
        testID="host-connection-error"
      />
    </View>
  );
}

export function HostDevicesPage({ serverId }: { serverId: string }) {
  const host = useHostProfile(serverId);

  if (!host) {
    return <HostNotFound />;
  }

  return (
    <View>
      <HostConnectionError serverId={serverId} />
      <ConnectedDevicesView serverId={serverId} />
    </View>
  );
}

export function HostToolsPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const host = useHostProfile(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);

  if (!host) {
    return <HostNotFound />;
  }

  return (
    <View>
      {isConnected ? (
        <>
          <SettingsSection title={t("settings.host.tools.instructionsTitle")}>
            <SettingsCard>
              <AppendSystemPromptRow serverId={serverId} />
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title={t("settings.host.tools.toolsTitle")}>
            <SettingsCard testID="host-page-inject-mcp-card">
              <HostAgentToolsRow serverId={serverId} />
            </SettingsCard>
            <SettingsCard>
              <ServerBrowserSettingsRow serverId={serverId} />
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title={t("settings.hostSections.agents")}>
            <RateLimitAutoResumeCard serverId={serverId} />
          </SettingsSection>
          <SettingsSection
            title={t("settings.hostSections.claudeCache")}
            info={t("settings.host.claudeCache.info")}
            testID="host-page-claude-cache-section"
          >
            <CacheWarmModeCard serverId={serverId} />
            <CacheWarmSubagentsCard serverId={serverId} />
            <CacheAutoCompactCard serverId={serverId} />
            <CacheAutoCompactSizeCard serverId={serverId} />
            <CacheMissLimitCard serverId={serverId} />
            <CacheExpiryStopCard serverId={serverId} />
            <ChildReportExpiredCacheCard serverId={serverId} />
            <ClearCacheMissesCard serverId={serverId} />
          </SettingsSection>
        </>
      ) : (
        <View style={[settingsStyles.card, styles.emptyCard]}>
          <Text style={styles.emptyText}>{t("settings.host.agents.unavailable")}</Text>
        </View>
      )}
      <AgentSkillsSection serverId={serverId} />
    </View>
  );
}

export function HostAgentProfilesPage({
  serverId,
  onBack,
  onRegisterBeforeLeave,
}: {
  serverId: string;
  onBack?: () => void;
  onRegisterBeforeLeave?: (guard: AgentProfilesBeforeLeaveGuard | null) => void;
}) {
  const { t } = useTranslation();
  const host = useHostProfile(serverId);

  if (!host) {
    return (
      <PageLayout
        title={t("settings.host.agentProfiles.sectionTitle")}
        onBack={onBack}
        titleTestID="settings-detail-header-title"
      >
        <HostNotFound />
      </PageLayout>
    );
  }

  return (
    <AgentProfilesPage
      serverId={serverId}
      onBack={onBack}
      onRegisterBeforeLeave={onRegisterBeforeLeave}
    />
  );
}

export function HostWorkspacesPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const host = useHostProfile(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);

  if (!host) {
    return <HostNotFound />;
  }

  return (
    <View>
      <HostConnectionError serverId={serverId} />
      {isConnected ? (
        <>
          <SettingsSection title={t("settings.hostSections.workspaces")}>
            <AutoArchiveMergedWorkspacesCard serverId={serverId} />
          </SettingsSection>
          <MetadataGenerationPage serverId={serverId} />
        </>
      ) : (
        <View style={[settingsStyles.card, styles.emptyCard]}>
          <Text style={styles.emptyText}>{t("settings.host.workspaces.unavailable")}</Text>
        </View>
      )}
    </View>
  );
}

export function HostProvidersPage({ serverId }: { serverId: string }) {
  const host = useHostProfile(serverId);
  const openProvider = useCallback(
    (providerId: string) => openProviderSettings(serverId, providerId),
    [serverId],
  );

  if (!host) {
    return <HostNotFound />;
  }

  return (
    <View>
      <ProviderList serverId={serverId} onOpenProvider={openProvider} />
    </View>
  );
}

export function HostUsagePage({ serverId }: { serverId: string }) {
  const host = useHostProfile(serverId);

  if (!host) {
    return <HostNotFound />;
  }

  return (
    <View>
      <HostUsageSection serverId={serverId} />
      <CliproxyapiUsageSection serverId={serverId} />
    </View>
  );
}

function HostAgentRuntimeSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supportsResume = useHostFeature(serverId, "resumeOnStartupSetting");
  const supportsIdleCleanup = useHostFeature(serverId, "idleRuntimeCleanupSetting");
  const { config } = useDaemonConfig(serverId);

  if (!isConnected || !config || (!supportsResume && !supportsIdleCleanup)) {
    return null;
  }

  return (
    <SettingsSection title={t("settings.host.daemon.runtimeTitle")}>
      <SettingsCard>
        {supportsResume ? <RestartRecoveryRow serverId={serverId} /> : null}
        {supportsIdleCleanup ? <IdleRuntimeCleanupRow serverId={serverId} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

export function HostDaemonPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const host = useHostProfile(serverId);
  const isLocalDaemon = useIsLocalDaemon(serverId);

  if (!host) {
    return <HostNotFound />;
  }

  return (
    <View>
      <HostStatusBadges serverId={serverId} />
      <HostConnectionError serverId={serverId} />

      {isLocalDaemon ? <LocalDaemonSection /> : null}

      {!isLocalDaemon ? <UpdateDaemonCard key={host.serverId} host={host} /> : null}

      <HostAgentRuntimeSection serverId={serverId} />

      <SettingsSection title={t("settings.host.daemon.dangerZone")}>
        <RestartDaemonCard host={host} />
      </SettingsSection>
    </View>
  );
}

function RestartDaemonCard({ host }: { host: HostProfile }) {
  const { t } = useTranslation();
  const daemonClient = useHostRuntimeClient(host.serverId);
  const isConnected = useHostRuntimeIsConnected(host.serverId);
  const runtime = getHostRuntimeStore();
  const [isRestarting, setIsRestarting] = useState(false);
  // Rendered in the card, not an Alert.alert: react-native-web's Alert is a no-op, and a failed
  // close-terminals restart must name the processes left running until the user retries.
  const [restartError, setRestartError] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  // COMPAT(terminalsSurviveRestart): added in v0.12.0, remove gate after 2027-04-21.
  const terminalsSurviveRestart = useSessionStore(
    (state) =>
      state.sessions[host.serverId]?.serverInfo?.features?.terminalsSurviveRestart === true,
  );

  useEffect(() => {
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const isHostConnected = useCallback(
    () => isHostRuntimeConnected(runtime.getSnapshot(host.serverId)),
    [host.serverId, runtime],
  );

  const waitForDaemonRestart = useCallback(async (request: Promise<void>) => {
    try {
      await request;
    } catch (error) {
      console.error("[HostPage] Daemon restart failed", error);
      if (isMountedRef.current) {
        setRestartError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (isMountedRef.current) setIsRestarting(false);
    }
  }, []);

  const startRestart = useCallback(
    (killTerminals: boolean) => {
      if (!daemonClient) {
        Alert.alert(
          t("settings.host.daemon.restart.unavailableTitle"),
          t("settings.host.daemon.restart.unavailableMessage"),
        );
        return;
      }
      if (!isHostConnected()) {
        Alert.alert(
          t("settings.host.daemon.restart.offlineTitle"),
          t("settings.host.daemon.restart.offlineMessage"),
        );
        return;
      }

      void confirmDialog({
        title: t("settings.host.daemon.restart.confirmTitle", { name: host.label }),
        message: killTerminals
          ? t("settings.host.daemon.restart.closeTerminalsConfirmMessage")
          : t("settings.host.daemon.restart.confirmMessage"),
        confirmLabel: killTerminals
          ? t("settings.host.daemon.restart.closeTerminals")
          : t("settings.host.daemon.restart.confirm"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      })
        .then((confirmed) => {
          if (!confirmed) return;
          setRestartError(null);
          setIsRestarting(true);
          const restartRequest = restartDaemonFromSettings(
            host.serverId,
            `settings_daemon_restart_${host.serverId}`,
            {
              restartServer: (reason, options) =>
                daemonClient.restartServer(reason, undefined, options),
              reconnect: () => daemonClient.ensureConnected(),
              getStatus: async () => ({
                ...(await daemonClient.getDaemonStatus()),
                serverId: daemonClient.getLastServerInfoMessage()?.serverId ?? "",
                version: daemonClient.getLastServerInfoMessage()?.version ?? null,
              }),
            },
            { killTerminals },
          );
          void waitForDaemonRestart(restartRequest);
          return;
        })
        .catch((error) => {
          console.error(`[HostPage] Failed to open restart confirmation for ${host.label}`, error);
          if (isMountedRef.current) {
            setRestartError(t("settings.host.daemon.restart.dialogFailedMessage"));
          }
        });
    },
    [daemonClient, host.label, host.serverId, isHostConnected, t, waitForDaemonRestart],
  );

  const handleRestart = useCallback(() => startRestart(false), [startRestart]);
  const handleRestartAndCloseTerminals = useCallback(() => startRestart(true), [startRestart]);

  return (
    <SettingsCard testID="host-page-restart-card">
      <SettingsRow
        label={t("settings.host.daemon.restart.title")}
        hint={t("settings.host.daemon.restart.hint")}
      >
        <Button
          variant="outline"
          leftIcon={restartIcon}
          onPress={handleRestart}
          disabled={isRestarting || !daemonClient || !isConnected}
          testID="host-page-restart-button"
        >
          {isRestarting
            ? t("settings.host.daemon.restart.restarting")
            : t("settings.host.daemon.restart.confirm")}
        </Button>
      </SettingsRow>
      {terminalsSurviveRestart ? (
        <SettingsRow hint={t("settings.host.daemon.restart.closeTerminalsHint")}>
          <Button
            variant="outline"
            onPress={handleRestartAndCloseTerminals}
            disabled={isRestarting || !daemonClient || !isConnected}
            testID="host-page-restart-close-terminals-button"
          >
            {t("settings.host.daemon.restart.closeTerminals")}
          </Button>
        </SettingsRow>
      ) : null}
      {restartError ? (
        <View style={styles.cardAlert}>
          <InlineAlert
            size="sm"
            variant="error"
            title={t("settings.host.daemon.restart.requestFailedTitle")}
            description={restartError}
            testID="host-page-restart-error"
          />
        </View>
      ) : null}
    </SettingsCard>
  );
}

type DaemonUpdateState =
  | { status: "idle" }
  | { status: "complete"; workerVersion: string }
  | { status: "updating"; phase: string }
  | { status: "failed"; title: string; message: string };

function UpdateDaemonCard({ host }: { host: HostProfile }) {
  const { t } = useTranslation();
  const daemonClient = useHostRuntimeClient(host.serverId);
  const isConnected = useHostRuntimeIsConnected(host.serverId);
  const runtime = getHostRuntimeStore();
  const [updateState, setUpdateState] = useState<DaemonUpdateState>({ status: "idle" });
  const isMountedRef = useRef(true);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const daemonVersion = useSessionStore(
    (state) => state.sessions[host.serverId]?.serverInfo?.version ?? null,
  );
  const supportsSelfUpdate = useSessionStore(
    (state) => state.sessions[host.serverId]?.serverInfo?.features?.daemonSelfUpdate === true,
  );
  const desktopManaged = useSessionStore(
    (state) => state.sessions[host.serverId]?.serverInfo?.desktopManaged === true,
  );

  const appVersion = resolveAppVersion();
  const hasVersionMismatch = isVersionMismatch(appVersion, daemonVersion);

  useEffect(() => {
    return () => {
      isMountedRef.current = false;
      unsubscribeRef.current?.();
    };
  }, []);

  const isHostConnected = useCallback(
    () => isHostRuntimeConnected(runtime.getSnapshot(host.serverId)),
    [host.serverId, runtime],
  );
  const handleUpdate = useCallback(() => {
    if (!daemonClient) {
      setUpdateState({
        status: "failed",
        title: t("settings.host.daemon.update.unavailableTitle"),
        message: t("settings.host.daemon.update.unavailableMessage"),
      });
      return;
    }
    if (!isHostConnected()) {
      setUpdateState({
        status: "failed",
        title: t("settings.host.daemon.update.offlineTitle"),
        message: t("settings.host.daemon.update.offlineMessage"),
      });
      return;
    }

    void confirmDialog({
      title: t("settings.host.daemon.update.confirmTitle", { name: host.label }),
      message: t("settings.host.daemon.update.confirmMessage"),
      confirmLabel: t("settings.host.daemon.update.confirm"),
      cancelLabel: t("common.actions.cancel"),
      destructive: false,
    })
      .then((confirmed) => {
        if (!confirmed || !isMountedRef.current) return;
        setUpdateState({
          status: "updating",
          phase: t("settings.host.daemon.update.phaseStarting"),
        });
        const requestId = `settings_daemon_update_${host.serverId}`;

        const unsubscribe = daemonClient.on("daemon.update.progress", (message) => {
          if (message.payload.requestId !== requestId) return;
          if (!isMountedRef.current) return;
          const { phase } = message.payload;
          if (phase === "starting")
            setUpdateState({
              status: "updating",
              phase: t("settings.host.daemon.update.phaseStarting"),
            });
          else if (phase === "downloading")
            setUpdateState({
              status: "updating",
              phase: t("settings.host.daemon.update.phaseDownloading"),
            });
          else if (phase === "installing")
            setUpdateState({
              status: "updating",
              phase: t("settings.host.daemon.update.phaseInstalling"),
            });
          else if (phase === "complete")
            setUpdateState({
              status: "updating",
              phase: t("settings.host.daemon.update.phaseComplete"),
            });
        });
        unsubscribeRef.current = unsubscribe;

        void updateDaemonFromSettings(host.serverId, {
          updateDaemon: () => daemonClient.updateDaemon(requestId),
          reconnect: () => daemonClient.ensureConnected(),
          getStatus: async () => ({
            ...(await daemonClient.getDaemonStatus()),
            serverId: daemonClient.getLastServerInfoMessage()?.serverId ?? "",
            version: daemonClient.getLastServerInfoMessage()?.version ?? null,
          }),
        })
          .then(({ workerVersion }) => {
            unsubscribeRef.current = null;
            unsubscribe();
            if (isMountedRef.current) setUpdateState({ status: "complete", workerVersion });
            return undefined;
          })
          .catch((error) => {
            unsubscribeRef.current = null;
            unsubscribe();
            console.error(`[HostPage] Failed to update daemon ${host.label}`, error);
            if (!isMountedRef.current) return;
            setUpdateState({
              status: "failed",
              title: t("settings.host.daemon.update.requestFailedTitle"),
              message: t("settings.host.daemon.update.requestFailedMessage", {
                error: error instanceof Error ? error.message : "Unknown error",
              }),
            });
          });
        return;
      })
      .catch((error) => {
        console.error(`[HostPage] Failed to open update confirmation for ${host.label}`, error);
        if (!isMountedRef.current) return;
        setUpdateState({
          status: "failed",
          title: t("settings.host.daemon.update.requestFailedTitle"),
          message: t("settings.host.daemon.update.dialogFailedMessage"),
        });
      });
  }, [daemonClient, host.label, host.serverId, isHostConnected, t]);

  const shouldShowUpdate = hasVersionMismatch && (supportsSelfUpdate || desktopManaged);
  if (!shouldShowUpdate && updateState.status !== "complete") {
    return null;
  }

  const isUpdating = updateState.status === "updating";
  const buttonLabel = isUpdating ? updateState.phase : t("settings.host.daemon.update.confirm");

  return (
    <SettingsCard testID="host-page-update-card">
      <SettingsRow
        label={t("settings.host.daemon.update.title")}
        hint={
          desktopManaged
            ? t("settings.host.daemon.update.desktopManagedHint")
            : t("settings.host.daemon.update.hint")
        }
      >
        <Button
          variant="outline"
          leftIcon={updateIcon}
          onPress={handleUpdate}
          disabled={desktopManaged || isUpdating || !daemonClient || !isConnected}
          testID="host-page-update-button"
        >
          {buttonLabel}
        </Button>
      </SettingsRow>
      {updateState.status === "complete" ? (
        <InlineAlert
          size="sm"
          variant="success"
          title={t("desktop.daemon.lifecycle.workerUpdated", {
            version: updateState.workerVersion,
          })}
          description={t("desktop.daemon.lifecycle.supervisorRefresh")}
        />
      ) : null}
      {updateState.status === "failed" ? (
        <View style={styles.cardAlert}>
          <InlineAlert
            size="sm"
            variant="error"
            title={updateState.title}
            description={updateState.message}
            testID="host-page-update-error"
          />
        </View>
      ) : null}
    </SettingsCard>
  );
}

function RateLimitAutoResumeCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);

  const handleValueChange = useCallback(
    (next: boolean) => {
      void patchConfig({ autoResumeOnRateLimit: next }).catch((error) => {
        console.error("[HostPage] Failed to update auto-resume on rate limits", error);
        Alert.alert(
          t("settings.host.rateLimitAutoResume.error", "Unable to update auto-resume setting"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig, t],
  );

  if (!isConnected) return null;

  return (
    <View style={settingsStyles.card} testID="host-page-rate-limit-auto-resume-card">
      <SettingsRow
        label={t("settings.host.rateLimitAutoResume.title", "Auto-resume on rate limits")}
        hint={t("settings.host.rateLimitAutoResume.hint")}
      >
        <Switch
          value={config?.autoResumeOnRateLimit !== false}
          onValueChange={handleValueChange}
          accessibilityLabel={t(
            "settings.host.rateLimitAutoResume.accessibilityLabel",
            "Auto-resume on rate limits",
          )}
          testID="host-page-rate-limit-auto-resume-switch"
        />
      </SettingsRow>
    </View>
  );
}

const HOST_COMPACT_SIZES = [100_000, 200_000, 300_000, 500_000] as const;
const HOST_MISS_LIMITS = [5, 10, 20, 50] as const;

function CacheWarmSubagentsCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);

  const handleValueChange = useCallback(
    (next: boolean) => {
      void patchConfig({ cacheWarmSubagents: next }).catch((error) => {
        console.error("[HostPage] Failed to update cache warm-up for child agents", error);
        Alert.alert(
          t("settings.host.cacheWarmSubagents.error"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig, t],
  );

  if (!isConnected) return null;

  return (
    <View style={settingsStyles.card} testID="host-page-cache-warm-subagents-card">
      <SettingsRow
        label={t("settings.host.cacheWarmSubagents.title")}
        hint={t("settings.host.cacheWarmSubagents.hint")}
      >
        <Switch
          value={config?.cacheWarmSubagents !== false}
          onValueChange={handleValueChange}
          accessibilityLabel={t("settings.host.cacheWarmSubagents.accessibilityLabel")}
          testID="host-page-cache-warm-subagents-switch"
        />
      </SettingsRow>
    </View>
  );
}

/** Host default for compacting at the warm-up idle cap; the cache pill overrides it per agent. */
function CacheAutoCompactCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);

  const handleValueChange = useCallback(
    (next: boolean) => {
      void patchConfig({ cacheAutoCompact: next }).catch((error) => {
        console.error("[HostPage] Failed to update compaction at the warm-up cap", error);
        Alert.alert(
          t("settings.host.cacheAutoCompact.error"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig, t],
  );

  if (!isConnected) return null;

  return (
    <View style={settingsStyles.card} testID="host-page-cache-auto-compact-card">
      <SettingsRow
        label={t("settings.host.cacheAutoCompact.title")}
        hint={t("settings.host.cacheAutoCompact.hint")}
      >
        <Switch
          value={config?.cacheAutoCompact === true}
          onValueChange={handleValueChange}
          accessibilityLabel={t("settings.host.cacheAutoCompact.accessibilityLabel")}
          testID="host-page-cache-auto-compact-switch"
        />
      </SettingsRow>
    </View>
  );
}

/** Patches one number of the host config, and offers the current value even when none lists it. */
function useHostNumberSetting(input: {
  serverId: string;
  field: "cacheMissLimit" | "cacheAutoCompactMinTokens";
  choices: readonly number[];
  value: number;
  formatChoice: (value: number) => string;
}) {
  const { t } = useTranslation();
  const { patchConfig } = useDaemonConfig(input.serverId);
  const { choices, field, formatChoice, value } = input;
  const options = useMemo(
    () =>
      [...new Set([...choices, value])]
        .sort((a, b) => a - b)
        .map((choice) => ({
          value: String(choice),
          label: formatChoice(choice),
          testID: `host-page-${field}-${choice}`,
        })),
    [choices, field, formatChoice, value],
  );
  const change = useCallback(
    (next: string) => {
      void patchConfig({ [field]: Number(next) }).catch((error) => {
        console.error("[HostPage] Failed to update a cache setting", error);
        Alert.alert(
          t(`settings.host.${field}.error`),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [field, patchConfig, t],
  );
  return { options, value: String(value), change };
}

/** Context size from which the idle cap compacts; shown only while that compaction is on. */
function CacheAutoCompactSizeCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "cacheMissLimit");
  const { config } = useDaemonConfig(serverId);
  const setting = useHostNumberSetting({
    serverId,
    field: "cacheAutoCompactMinTokens",
    choices: HOST_COMPACT_SIZES,
    value: resolveCacheAutoCompactMinTokens({
      explicitValue: undefined,
      hostDefault: config?.cacheAutoCompactMinTokens,
    }),
    formatChoice: formatTokenCount,
  });

  if (!isConnected || !supported || config?.cacheAutoCompact !== true) return null;

  return (
    <View style={settingsStyles.card} testID="host-page-cache-auto-compact-size-card">
      <PolicyRow
        title={t("settings.host.cacheAutoCompactMinTokens.title")}
        hint={t("settings.host.cacheAutoCompactMinTokens.hint")}
      >
        <SegmentedControl
          options={setting.options}
          value={setting.value}
          onValueChange={setting.change}
          testID="host-page-cache-auto-compact-size"
        />
      </PolicyRow>
    </View>
  );
}

/** Stops an agent whose cache misses pass the limit, until the user clears them. */
function CacheMissLimitCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "cacheMissLimit");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const enabled = config?.cacheMissLimitEnabled !== false;
  const setting = useHostNumberSetting({
    serverId,
    field: "cacheMissLimit",
    choices: HOST_MISS_LIMITS,
    value:
      resolveCacheMissLimit({ enabled: true, limit: config?.cacheMissLimit }) ??
      DEFAULT_CACHE_MISS_LIMIT,
    formatChoice: String,
  });
  const toggle = useCallback(
    (next: boolean) => {
      void patchConfig({ cacheMissLimitEnabled: next }).catch((error) => {
        console.error("[HostPage] Failed to update the cache miss limit", error);
        Alert.alert(
          t("settings.host.cacheMissLimit.error"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig, t],
  );

  if (!isConnected || !supported) return null;

  return (
    <View style={settingsStyles.card} testID="host-page-cache-miss-limit-card">
      <SettingsRow
        label={t("settings.host.cacheMissLimit.title")}
        hint={t("settings.host.cacheMissLimit.hint")}
      >
        <Switch
          value={enabled}
          onValueChange={toggle}
          accessibilityLabel={t("settings.host.cacheMissLimit.title")}
          testID="host-page-cache-miss-limit-switch"
        />
      </SettingsRow>
      {enabled ? (
        <PolicyRow
          title={t("settings.host.cacheMissLimit.countTitle")}
          hint={t("settings.host.cacheMissLimit.countHint")}
        >
          <SegmentedControl
            options={setting.options}
            value={setting.value}
            onValueChange={setting.change}
            testID="host-page-cache-miss-limit"
          />
        </PolicyRow>
      ) : null}
    </View>
  );
}

/**
 * A setting row whose control is a segmented choice. On a phone the choice sits under the text:
 * beside it, three options leave the hint a column a few words wide.
 */
function PolicyRow({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: ReactNode;
}) {
  return (
    <SettingsRow label={title} hint={hint}>
      {children}
    </SettingsRow>
  );
}

/** What the daemon does with a Claude process once the agent's cache expires. */
function CacheExpiryStopCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "cacheExpiryStop");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const value = resolveCacheExpiryStopPolicy(config?.cacheExpiryStop);
  const options = useMemo(
    () =>
      CACHE_EXPIRY_STOP_POLICIES.map((policy) => ({
        value: policy,
        label: t(`settings.host.cacheExpiryStop.options.${policy}`),
        testID: `host-page-cache-expiry-stop-${policy}`,
      })),
    [t],
  );

  const handleValueChange = useCallback(
    (next: CacheExpiryStopPolicy) => {
      void patchConfig({ cacheExpiryStop: next }).catch((error) => {
        console.error("[HostPage] Failed to update the cache expiry setting", error);
        Alert.alert(
          t("settings.host.cacheExpiryStop.error"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig, t],
  );

  if (!isConnected || !supported) return null;

  return (
    <View style={settingsStyles.card} testID="host-page-cache-expiry-stop-card">
      <PolicyRow
        title={t("settings.host.cacheExpiryStop.title")}
        hint={t(`settings.host.cacheExpiryStop.hints.${value}`)}
      >
        <SegmentedControl
          options={options}
          value={value}
          onValueChange={handleValueChange}
          testID="host-page-cache-expiry-stop"
        />
      </PolicyRow>
    </View>
  );
}

/** How warm-up reaches the cache: v1 pings the agent, v2 (experimental) forks the session. */
function CacheWarmModeCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "cacheWarmMode");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const value = resolveCacheWarmMode(config?.cacheWarmMode);
  const options = useMemo(
    () =>
      CACHE_WARM_MODES.map((mode) => ({
        value: mode,
        label: t(`settings.host.cacheWarmMode.options.${mode}`),
        testID: `host-page-cache-warm-mode-${mode}`,
      })),
    [t],
  );

  const handleValueChange = useCallback(
    (next: CacheWarmMode) => {
      void patchConfig({ cacheWarmMode: next }).catch((error) => {
        console.error("[HostPage] Failed to update the warm-up method", error);
        Alert.alert(
          t("settings.host.cacheWarmMode.error"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig, t],
  );

  if (!isConnected || !supported) return null;

  return (
    <View style={settingsStyles.card} testID="host-page-cache-warm-mode-card">
      <PolicyRow
        title={t("settings.host.cacheWarmMode.title")}
        hint={t(`settings.host.cacheWarmMode.hints.${value}`)}
      >
        <SegmentedControl
          options={options}
          value={value}
          onValueChange={handleValueChange}
          testID="host-page-cache-warm-mode"
        />
      </PolicyRow>
    </View>
  );
}

/** Clears the red miss count on every agent of the host; session insights keep the totals. */
function ClearCacheMissesCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "promptCacheClearMisses");
  const client = useHostRuntimeClient(serverId);
  // A joined string keeps the selector's result stable between renders.
  const agentIdsText = useSessionStore((state) => {
    const agents = state.sessions[serverId]?.agents;
    return agents ? agentIdsWithVisibleMisses(agents.values()).join(",") : "";
  });
  const agentIds = useMemo(() => (agentIdsText ? agentIdsText.split(",") : []), [agentIdsText]);
  const [clearing, setClearing] = useState(false);

  const handleClear = useCallback(() => {
    if (!client || agentIds.length === 0) return;
    setClearing(true);
    void client
      .clearPromptCacheMisses({ agentIds })
      .then((payload) => {
        // Agents that cleared stop counting; the error names the ones that did not.
        if (payload.error) throw new Error(payload.error);
        return undefined;
      })
      .catch((error) => {
        console.error("[HostPage] Failed to clear miss counts", error);
        Alert.alert(
          t("settings.host.clearCacheMisses.error"),
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => setClearing(false));
  }, [agentIds, client, t]);

  if (!isConnected || !supported) return null;

  return (
    <View style={settingsStyles.card} testID="host-page-clear-cache-misses-card">
      <SettingsRow
        label={t("settings.host.clearCacheMisses.title")}
        hint={t("settings.host.clearCacheMisses.hint", { count: agentIds.length })}
      >
        <Button
          variant="outline"
          disabled={clearing || agentIds.length === 0}
          onPress={handleClear}
          testID="host-page-clear-cache-misses-button"
        >
          {t("settings.host.clearCacheMisses.action")}
        </Button>
      </SettingsRow>
    </View>
  );
}

/** What a child agent's report does to an orchestrator whose cache has expired. */
function ChildReportExpiredCacheCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "childReportExpiredCache");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const value = resolveChildReportExpiredCachePolicy(config?.childReportExpiredCache);
  const options = useMemo(
    () =>
      CHILD_REPORT_EXPIRED_CACHE_POLICIES.map((policy) => ({
        value: policy,
        label: t(`settings.host.childReportExpiredCache.options.${policy}`),
        testID: `host-page-child-report-expired-cache-${policy}`,
      })),
    [t],
  );

  const handleValueChange = useCallback(
    (next: ChildReportExpiredCachePolicy) => {
      void patchConfig({ childReportExpiredCache: next }).catch((error) => {
        console.error("[HostPage] Failed to update the child report setting", error);
        Alert.alert(
          t("settings.host.childReportExpiredCache.error"),
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig, t],
  );

  if (!isConnected || !supported) return null;

  return (
    <View style={settingsStyles.card} testID="host-page-child-report-expired-cache-card">
      <PolicyRow
        title={t("settings.host.childReportExpiredCache.title")}
        hint={t(`settings.host.childReportExpiredCache.hints.${value}`)}
      >
        <SegmentedControl
          options={options}
          value={value}
          onValueChange={handleValueChange}
          testID="host-page-child-report-expired-cache"
        />
      </PolicyRow>
    </View>
  );
}

function AutoArchiveMergedWorkspacesCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);

  const handleValueChange = useCallback(
    (next: boolean) => {
      void patchConfig({ autoArchiveAfterMerge: next }).catch((error) => {
        console.error("[HostPage] Failed to update auto-archive after merge", error);
        Alert.alert(
          "Unable to update workspaces",
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig],
  );

  if (!isConnected) return null;

  return (
    <SettingsCard testID="host-page-auto-archive-merged-workspaces-card">
      <SettingsRow
        label={t("settings.host.workspaces.archiveAfterMerge.label")}
        hint={t("settings.host.workspaces.archiveAfterMerge.description")}
      >
        <Switch
          value={config?.autoArchiveAfterMerge === true}
          onValueChange={handleValueChange}
          accessibilityLabel={t("settings.host.workspaces.archiveAfterMerge.label")}
          testID="host-page-auto-archive-merged-workspaces-switch"
        />
      </SettingsRow>
    </SettingsCard>
  );
}

function EnableTerminalAgentHooksCard({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);

  const handleValueChange = useCallback(
    (next: boolean) => {
      void patchConfig({ enableTerminalAgentHooks: next }).catch((error) => {
        console.error("[HostPage] Failed to update terminal agent hooks", error);
        Alert.alert(
          "Unable to update terminal agent hooks",
          error instanceof Error ? error.message : String(error),
        );
      });
    },
    [patchConfig],
  );

  if (!isConnected) return null;

  return (
    <SettingsCard testID="host-page-terminal-agent-hooks-card">
      <SettingsRow
        label={t("settings.host.terminalAgents.hooks.label")}
        hint={t("settings.host.terminalAgents.hooks.description")}
      >
        <Switch
          value={config?.enableTerminalAgentHooks === true}
          onValueChange={handleValueChange}
          accessibilityLabel={t("settings.host.terminalAgents.hooks.label")}
          testID="host-page-terminal-agent-hooks-switch"
        />
      </SettingsRow>
    </SettingsCard>
  );
}

function AppendSystemPromptRow({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);
  const persistedPrompt = config?.appendSystemPrompt ?? "";
  const [draft, setDraft] = useState(persistedPrompt);
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const header = useMemo<SheetHeader>(
    () => ({ title: t("settings.host.orchestration.systemPrompt.sheetTitle") }),
    [t],
  );

  useEffect(() => {
    setDraft(persistedPrompt);
  }, [persistedPrompt]);

  const hasChanges = draft !== persistedPrompt;

  const handleOpen = useCallback(() => {
    setDraft(persistedPrompt);
    setIsEditing(true);
  }, [persistedPrompt]);

  const handleClose = useCallback(() => {
    if (isSaving) return;
    setDraft(persistedPrompt);
    setIsEditing(false);
  }, [isSaving, persistedPrompt]);

  const handleSave = useCallback(() => {
    setIsSaving(true);
    void patchConfig({ appendSystemPrompt: draft })
      .then(() => {
        setIsEditing(false);
        return;
      })
      .catch((error) => {
        console.error("[HostPage] Failed to save append system prompt", error);
      })
      .finally(() => setIsSaving(false));
  }, [draft, patchConfig]);

  const handleReset = useCallback(() => {
    setDraft(persistedPrompt);
  }, [persistedPrompt]);

  if (!isConnected) return null;

  return (
    <>
      <SettingsRow
        label={t("settings.host.orchestration.systemPrompt.title")}
        hint={t("settings.host.orchestration.systemPrompt.hint")}
        testID="host-page-append-system-prompt-card"
      >
        <Button variant="outline" onPress={handleOpen} testID="host-page-append-system-prompt-edit">
          {t("settings.host.orchestration.systemPrompt.edit")}
        </Button>
      </SettingsRow>

      {isEditing ? (
        <AdaptiveModalSheet
          header={header}
          visible
          onClose={handleClose}
          testID="host-page-append-system-prompt-sheet"
          desktopMaxWidth={560}
        >
          <FormTextInput
            multiline
            numberOfLines={4}
            testID="host-page-append-system-prompt-input"
            accessibilityLabel={t("settings.host.orchestration.systemPrompt.accessibilityLabel")}
            initialValue={draft}
            onChangeText={setDraft}
            placeholder={t("settings.host.orchestration.systemPrompt.placeholder")}
          />
          <View style={styles.appendPromptActions}>
            <Button
              variant="ghost"
              onPress={handleReset}
              disabled={!hasChanges || isSaving}
              testID="host-page-append-system-prompt-reset"
            >
              {t("settings.host.orchestration.systemPrompt.reset")}
            </Button>
            <Button
              variant="default"
              onPress={handleSave}
              disabled={!hasChanges || isSaving}
              testID="host-page-append-system-prompt-save"
            >
              {isSaving
                ? t("settings.host.orchestration.systemPrompt.saving")
                : t("settings.host.orchestration.systemPrompt.save")}
            </Button>
          </View>
        </AdaptiveModalSheet>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------------------
// Terminal Profiles
// ---------------------------------------------------------------------------

function generateProfileId(): string {
  return `profile_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

function parseArgsString(raw: string): string[] | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const EMPTY_PROFILE_DRAFT: ProfileDraft = { name: "", command: "", args: "" };

interface TerminalProfileRowProps {
  profile: TerminalProfile;
  isFirst: boolean;
  isLast: boolean;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onMoveUp: (id: string) => void;
  onMoveDown: (id: string) => void;
}

function TerminalProfileRow({
  profile,
  isFirst,
  isLast,
  onEdit,
  onRemove,
  onMoveUp,
  onMoveDown,
}: TerminalProfileRowProps) {
  const { t } = useTranslation();

  const handleEdit = useCallback(() => onEdit(profile.id), [onEdit, profile.id]);
  const handleRemove = useCallback(() => onRemove(profile.id), [onRemove, profile.id]);
  const handleMoveUp = useCallback(() => onMoveUp(profile.id), [onMoveUp, profile.id]);
  const handleMoveDown = useCallback(() => onMoveDown(profile.id), [onMoveDown, profile.id]);

  const commandText =
    profile.args && profile.args.length > 0
      ? `${profile.command} ${profile.args.join(" ")}`
      : profile.command;

  const icon = getTerminalProfileIcon(profile);
  const leading = useMemo(
    () => (
      <View style={terminalProfileStyles.iconWrapper}>
        {icon ? (
          <ThemedDynamicProviderIcon
            iconKey={icon}
            size={ICON_SIZE.md}
            uniProps={mutedColorMapping}
          />
        ) : (
          <ThemedProfileSquareTerminal size={ICON_SIZE.md} uniProps={mutedColorMapping} />
        )}
      </View>
    ),
    [icon],
  );

  return (
    <SettingsRow
      leading={leading}
      label={profile.name}
      hint={commandText}
      testID={`terminal-profile-row-${profile.id}`}
    >
      <View style={terminalProfileStyles.rowActions}>
        <Button
          variant="ghost"
          leftIcon={moveUpIcon}
          onPress={handleMoveUp}
          disabled={isFirst}
          accessibilityLabel={t("settings.host.terminalProfiles.moveUp")}
          testID={`terminal-profile-move-up-${profile.id}`}
        />
        <Button
          variant="ghost"
          leftIcon={moveDownIcon}
          onPress={handleMoveDown}
          disabled={isLast}
          accessibilityLabel={t("settings.host.terminalProfiles.moveDown")}
          testID={`terminal-profile-move-down-${profile.id}`}
        />
        <Button
          variant="ghost"
          leftIcon={editProfileIcon}
          onPress={handleEdit}
          accessibilityLabel={t("settings.host.terminalProfiles.editProfile")}
          testID={`terminal-profile-edit-${profile.id}`}
        />
        <Button
          variant="ghost"
          leftIcon={removeProfileIcon}
          onPress={handleRemove}
          accessibilityLabel={t("settings.host.terminalProfiles.remove")}
          testID={`terminal-profile-remove-${profile.id}`}
        />
      </View>
    </SettingsRow>
  );
}

function TerminalProfilesSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);
  const [editingProfile, setEditingProfile] = useState<{
    id: string;
    draft: ProfileDraft;
  } | null>(null);
  const [isAdding, setIsAdding] = useState(false);

  // Settings edits what is persisted, not the adopted view. Any save here
  // writes the whole list back, so resolving first would bake read-time prompt
  // adoption into the user's config the first time they reorder a row.
  const profiles = useMemo(
    () => (config ? (config.terminalProfiles ?? DEFAULT_TERMINAL_PROFILES) : null),
    [config],
  );

  const saveProfiles = useCallback(
    async (next: TerminalProfile[]) => {
      await patchConfig({ terminalProfiles: next });
    },
    [patchConfig],
  );

  const handleAddOpen = useCallback(() => setIsAdding(true), []);
  const handleAddClose = useCallback(() => setIsAdding(false), []);

  const handleAddSave = useCallback(
    async (draft: ProfileDraft) => {
      const current = profiles ? [...profiles] : [];
      const next: TerminalProfile[] = [
        ...current,
        {
          id: generateProfileId(),
          name: draft.name,
          command: draft.command,
          args: parseArgsString(draft.args),
        },
      ];
      await saveProfiles(next);
      setIsAdding(false);
    },
    [profiles, saveProfiles],
  );

  const handleEditOpen = useCallback(
    (id: string) => {
      const profile = profiles?.find((p) => p.id === id);
      if (!profile) return;
      setEditingProfile({
        id,
        draft: {
          name: profile.name,
          command: profile.command,
          args: profile.args ? profile.args.join(" ") : "",
        },
      });
    },
    [profiles],
  );

  const handleEditClose = useCallback(() => setEditingProfile(null), []);

  const handleEditSave = useCallback(
    async (draft: ProfileDraft) => {
      if (!editingProfile || !profiles) return;
      const next: TerminalProfile[] = profiles.map((p) =>
        p.id === editingProfile.id
          ? {
              ...p,
              name: draft.name,
              command: draft.command,
              args: parseArgsString(draft.args),
            }
          : p,
      );
      await saveProfiles(next);
      setEditingProfile(null);
    },
    [editingProfile, profiles, saveProfiles],
  );

  const handleRemove = useCallback(
    (id: string) => {
      const profile = profiles?.find((p) => p.id === id);
      if (!profile) return;
      void confirmDialog({
        title: t("settings.host.terminalProfiles.removeConfirmTitle"),
        message: t("settings.host.terminalProfiles.removeConfirmMessage", {
          name: profile.name,
        }),
        confirmLabel: t("settings.host.terminalProfiles.remove"),
        cancelLabel: t("common.actions.cancel"),
        destructive: true,
      }).then(async (confirmed) => {
        if (!confirmed || !profiles) return;
        try {
          await saveProfiles(profiles.filter((p) => p.id !== id));
        } catch (error) {
          Alert.alert(
            t("common.errors.unableToSave"),
            error instanceof Error ? error.message : String(error),
          );
        }
        return;
      });
    },
    [profiles, saveProfiles, t],
  );

  const handleMoveUp = useCallback(
    async (id: string) => {
      if (!profiles) return;
      const index = profiles.findIndex((p) => p.id === id);
      if (index <= 0) return;
      const next = [...profiles];
      const [item] = next.splice(index, 1);
      next.splice(index - 1, 0, item);
      try {
        await saveProfiles(next);
      } catch (error) {
        Alert.alert(
          t("common.errors.unableToSave"),
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    [profiles, saveProfiles, t],
  );

  const handleMoveDown = useCallback(
    async (id: string) => {
      if (!profiles) return;
      const index = profiles.findIndex((p) => p.id === id);
      if (index < 0 || index >= profiles.length - 1) return;
      const next = [...profiles];
      const [item] = next.splice(index, 1);
      next.splice(index + 1, 0, item);
      try {
        await saveProfiles(next);
      } catch (error) {
        Alert.alert(
          t("common.errors.unableToSave"),
          error instanceof Error ? error.message : String(error),
        );
      }
    },
    [profiles, saveProfiles, t],
  );

  const addButton = useMemo(
    () => (
      <Button
        variant="ghost"
        leftIcon={addProfileIcon}
        onPress={handleAddOpen}
        disabled={!isConnected || !profiles}
        testID="terminal-profiles-add-button"
      />
    ),
    [handleAddOpen, isConnected, profiles],
  );

  if (!isConnected) {
    return (
      <View style={settingsStyles.card} testID="terminal-profiles-unavailable">
        <View style={terminalProfileStyles.emptyCard}>
          <Text style={terminalProfileStyles.emptyText}>
            {t("settings.host.terminalProfiles.unavailable")}
          </Text>
        </View>
      </View>
    );
  }

  return (
    <>
      <SettingsSection
        title={t("settings.host.terminalProfiles.sectionTitle")}
        trailing={addButton}
        testID="terminal-profiles-section"
      >
        <SettingsCard testID="terminal-profiles-card">
          {profiles && profiles.length > 0 ? (
            profiles.map((profile, index) => (
              <TerminalProfileRow
                key={profile.id}
                profile={profile}
                isFirst={index === 0}
                isLast={index === profiles.length - 1}
                onEdit={handleEditOpen}
                onRemove={handleRemove}
                onMoveUp={handleMoveUp}
                onMoveDown={handleMoveDown}
              />
            ))
          ) : (
            <View style={terminalProfileStyles.emptyCard}>
              <Text style={terminalProfileStyles.emptyText}>
                {t("settings.host.terminalProfiles.emptyState")}
              </Text>
            </View>
          )}
        </SettingsCard>
      </SettingsSection>

      <TerminalProfileEditModal
        visible={isAdding}
        title={t("settings.host.terminalProfiles.addProfileTitle")}
        initialDraft={EMPTY_PROFILE_DRAFT}
        onClose={handleAddClose}
        onSave={handleAddSave}
        testID="terminal-profile-edit-modal"
      />

      {editingProfile ? (
        <TerminalProfileEditModal
          visible
          title={t("settings.host.terminalProfiles.editProfileTitle")}
          initialDraft={editingProfile.draft}
          onClose={handleEditClose}
          onSave={handleEditSave}
        />
      ) : null}
    </>
  );
}

export function HostTerminalsPage({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const host = useHostProfile(serverId);

  if (!host) {
    return <HostNotFound />;
  }

  return (
    <View>
      <SettingsSection title={t("settings.host.terminalAgents.title")}>
        <EnableTerminalAgentHooksCard serverId={serverId} />
      </SettingsSection>
      <TerminalProfilesSection serverId={serverId} />
    </View>
  );
}

const terminalProfileStyles = StyleSheet.create((theme) => ({
  iconWrapper: {
    width: theme.iconSize.md,
    alignItems: "center",
    justifyContent: "center",
  },
  rowActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 0,
  },
  emptyCard: {
    padding: theme.spacing[4],
    alignItems: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));

const styles = StyleSheet.create((theme) => ({
  policyRowStacked: {
    alignItems: "flex-start",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[4],
    paddingHorizontal: theme.spacing[4],
  },
  cardAlert: {
    marginHorizontal: theme.spacing[4],
    marginBottom: theme.spacing[4],
  },
  identityBadges: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexWrap: "wrap",
    marginBottom: theme.spacing[6],
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: theme.borderRadius.full,
  },
  badgePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 4,
    borderRadius: theme.borderRadius.full,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface3,
    maxWidth: 200,
  },
  badgeText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
  },
  connectionError: {
    marginBottom: theme.spacing[6],
  },
  appendPromptActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  emptyCard: {
    padding: theme.spacing[4],
    alignItems: "center",
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
}));
