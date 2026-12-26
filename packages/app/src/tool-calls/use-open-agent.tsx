import {
  useCallback,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Text } from "react-native";
import { router, type Href } from "expo-router";
import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { McpToolIdentity, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import {
  getToolCallOpenTarget,
  type ToolCallStatus,
} from "@getpaseo/protocol/paseo-tool-presentation/index";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { getIsElectron } from "@/constants/platform";
import { queryClient as singletonQueryClient } from "@/data/query-client";
import { useBrowserStore } from "@/desktop/browser/store";
import type { ListTerminalsPayload } from "@/screens/workspace/terminals/state";
import { useServerBrowserStore } from "@/server-browser/store";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { collectAllTabs } from "@/stores/workspace-layout-actions";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { openExternalUrl } from "@/utils/open-external-url";
import {
  resolveToolCallOpenAction,
  type OpenTargetLabelKey,
  type ResolveToolCallOpenActionDeps,
  type TerminalQuerySnapshot,
} from "./open-target-action";

const ThemedArrow = withUnistyles(ArrowUpRight);
const mutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const foregroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });

const DEFAULT_DEPS: ResolveToolCallOpenActionDeps = {
  navigateToAgent,
  navigateToWorkspace,
  pushRoute: (route) => router.push(route as Href),
  openExternalUrl,
};

export interface UseOpenTargetTrailingInput {
  serverId: string | undefined;
  workspaceId?: string;
  toolName: string;
  mcp?: McpToolIdentity;
  status?: ToolCallStatus;
  detail: ToolCallDetail | undefined;
  metadata?: Record<string, unknown>;
  onOpenFilePath?: (filePath: string) => void;
}

function readTerminalSnapshots(
  queryClient: QueryClient,
  host: string | undefined,
): TerminalQuerySnapshot[] {
  if (!host) return [];
  const queries = queryClient.getQueryCache().findAll({ queryKey: ["terminals", host] });
  const snapshots: TerminalQuerySnapshot[] = [];
  for (const query of queries) {
    if (query.state.status !== "success" || !query.state.data) continue;
    const key = query.queryKey;
    snapshots.push({
      workspaceDirectory: typeof key[2] === "string" ? key[2] : null,
      workspaceId: typeof key[3] === "string" ? key[3] : null,
      data: query.state.data as ListTerminalsPayload,
    });
  }
  return snapshots;
}

function useTerminalQueryRevision(enabled: boolean, host: string | undefined): string {
  const contextClient = useContext(QueryClientContext);
  const queryClient = contextClient ?? singletonQueryClient;
  return useSyncExternalStore(
    useCallback(
      (onStoreChange) => {
        if (!enabled || !host) return () => {};
        return queryClient.getQueryCache().subscribe((event) => {
          const key = event.query.queryKey;
          if (Array.isArray(key) && key[0] === "terminals" && key[1] === host) {
            onStoreChange();
          }
        });
      },
      [enabled, host, queryClient],
    ),
    () => {
      if (!enabled || !host) return "";
      return queryClient
        .getQueryCache()
        .findAll({ queryKey: ["terminals", host] })
        .map((query) => `${query.queryHash}:${query.state.status}:${query.state.dataUpdatedAt}`)
        .join("|");
    },
    () => "",
  );
}

function findLayoutTabWorkspaceId(
  state: ReturnType<typeof useWorkspaceLayoutStore.getState>,
  host: string,
  kind: "terminal" | "browser",
  id: string,
): string | null {
  const prefix = `${host}:`;
  for (const [workspaceKey, layout] of Object.entries(state.layoutByWorkspace)) {
    if (!workspaceKey.startsWith(prefix)) continue;
    const tabs = [
      ...collectAllTabs(layout.root),
      ...(state.sheetsByWorkspace[workspaceKey] ?? []).map((sheet) => sheet.tab),
    ];
    const matched = tabs.some((tab) =>
      kind === "terminal"
        ? tab.target.kind === "terminal" && tab.target.terminalId === id
        : tab.target.kind === "browser" && tab.target.browserId === id,
    );
    if (matched) return workspaceKey.slice(prefix.length);
  }
  return null;
}

/**
 * The trailing open button of a Paseo tool row or notification row. Undefined when the row names
 * nothing openable, the call failed/removed the target, the host is offline, or the app knows
 * the target (such as a terminal or browser tab) is closed.
 */
export function useOpenTargetTrailing(
  input: UseOpenTargetTrailingInput,
): (() => ReactNode) | undefined {
  const { toolName, mcp, status, detail, metadata, workspaceId, onOpenFilePath } = input;
  const target = useMemo(
    () => getToolCallOpenTarget({ toolName, mcp, status, detail, metadata }),
    [detail, mcp, metadata, status, toolName],
  );
  const host = target?.serverId ?? input.serverId;

  const hostConnected = useSessionStore((state) => Boolean(host && state.sessions[host]));
  const workspaces = useSessionStore((state) =>
    host && (target?.kind === "terminal" || target?.kind === "task")
      ? state.sessions[host]?.workspaces
      : undefined,
  );
  const projects = useSessionStore((state) =>
    host && target?.kind === "task" ? state.sessions[host]?.projects : undefined,
  );

  const contextClient = useContext(QueryClientContext);
  const queryClient = contextClient ?? singletonQueryClient;
  const terminalRevision = useTerminalQueryRevision(target?.kind === "terminal", host);
  const terminalSnapshots = useMemo(() => {
    void terminalRevision;
    return target?.kind === "terminal" ? readTerminalSnapshots(queryClient, host) : [];
  }, [host, queryClient, target?.kind, terminalRevision]);

  const layoutTabWorkspaceId = useWorkspaceLayoutStore((state) => {
    if (!host || !target) return null;
    if (target.kind !== "terminal" && target.kind !== "browser") return null;
    return findLayoutTabWorkspaceId(state, host, target.kind, target.id);
  });

  const desktopBrowserExists = useBrowserStore((state) =>
    target?.kind === "browser" ? Boolean(state.browsersById[target.id]) : false,
  );
  const serverBrowserTabWorkspaceId = useServerBrowserStore((state) =>
    target?.kind === "browser" && host
      ? (state.hosts[host]?.tabs.find((tab) => tab.browserId === target.id)?.workspaceId ?? null)
      : null,
  );

  const action = useMemo(
    () =>
      resolveToolCallOpenAction({
        target,
        host,
        hostConnected,
        currentWorkspaceId: workspaceId,
        workspaces,
        projects,
        terminalSnapshots,
        layoutTabWorkspaceId,
        serverBrowserTabWorkspaceId,
        desktopBrowserExists,
        isDesktopApp: getIsElectron(),
        onOpenFilePath,
        deps: DEFAULT_DEPS,
      }),
    [
      desktopBrowserExists,
      host,
      hostConnected,
      layoutTabWorkspaceId,
      onOpenFilePath,
      projects,
      serverBrowserTabWorkspaceId,
      target,
      terminalSnapshots,
      workspaceId,
      workspaces,
    ],
  );

  return useMemo(() => {
    if (!action) return undefined;
    return () => (
      <OpenTargetButton labelKey={action.labelKey} testID={action.testID} onOpen={action.onOpen} />
    );
  }, [action]);
}

export { useOpenTargetTrailing as useOpenAgentTrailing };

function OpenTargetButton({
  labelKey,
  testID,
  onOpen,
}: {
  labelKey: OpenTargetLabelKey;
  testID: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const [hovered, setHovered] = useState(false);
  const hoverIn = useCallback(() => setHovered(true), []);
  const hoverOut = useCallback(() => setHovered(false), []);
  const label = t(labelKey);
  return (
    <PressHighlight
      onPress={onOpen}
      onHoverIn={hoverIn}
      onHoverOut={hoverOut}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      style={styles.button}
      highlightStyle={styles.buttonHovered}
      testID={testID}
    >
      {isCompact ? null : (
        <Text style={[styles.label, hovered && styles.labelHovered]}>{label}</Text>
      )}
      <ThemedArrow size={ICON_SIZE.sm} uniProps={hovered ? foregroundMapping : mutedMapping} />
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  button: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    marginLeft: theme.spacing[1],
    marginRight: theme.spacing[1],
    paddingVertical: 2,
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  buttonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  labelHovered: {
    color: theme.colors.foreground,
  },
}));
