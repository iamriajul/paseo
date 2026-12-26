import type { WorkspaceDescriptor, ProjectDescriptor } from "@/stores/session-store";
import { classifyLink } from "@getpaseo/protocol/link-classification";
import type {
  ToolCallOpenTarget,
  ToolCallOpenTargetKind,
} from "@getpaseo/protocol/paseo-tool-presentation/index";
import type { ListTerminalsPayload } from "@/screens/workspace/terminals/state";
import type { NavigateToWorkspaceInput } from "@/stores/navigation-active-workspace-store";
import { buildBacklogRoute, buildSchedulesRoute } from "@/utils/host-routes";
import type { NavigateToAgentInput } from "@/utils/navigate-to-agent";
import { normalizeWorkspacePath } from "@/utils/workspace-identity";

export const OPEN_TARGET_LABEL_KEYS = {
  agent: "message.actions.openAgent",
  workspace: "message.actions.openWorkspace",
  terminal: "message.actions.openTerminal",
  schedule: "message.actions.openSchedule",
  pull_request: "message.actions.openPullRequest",
  browser: "message.actions.openBrowser",
  task: "message.actions.openTask",
  file: "message.actions.openFile",
} as const satisfies Record<ToolCallOpenTargetKind, string>;

export type OpenTargetLabelKey = (typeof OPEN_TARGET_LABEL_KEYS)[ToolCallOpenTargetKind];

export interface ResolvedToolCallOpenAction {
  kind: ToolCallOpenTargetKind;
  labelKey: OpenTargetLabelKey;
  testID: string;
  onOpen: () => void;
}

export interface TerminalQuerySnapshot {
  workspaceDirectory?: string | null;
  workspaceId?: string | null;
  data: ListTerminalsPayload;
}

export interface ResolveToolCallOpenActionDeps {
  navigateToAgent: (input: NavigateToAgentInput) => unknown;
  navigateToWorkspace: (input: NavigateToWorkspaceInput) => unknown;
  pushRoute: (route: string) => void;
  openExternalUrl: (url: string) => Promise<void>;
}

export interface ResolveToolCallOpenActionInput {
  target: ToolCallOpenTarget | null;
  host: string | undefined;
  hostConnected: boolean;
  currentWorkspaceId?: string;
  workspaces?: ReadonlyMap<string, WorkspaceDescriptor>;
  projects?: ReadonlyMap<string, ProjectDescriptor>;
  terminalSnapshots?: readonly TerminalQuerySnapshot[];
  layoutTabWorkspaceId?: string | null;
  serverBrowserTabWorkspaceId?: string | null;
  desktopBrowserExists?: boolean;
  isDesktopApp?: boolean;
  onOpenFilePath?: (filePath: string) => void;
  deps: ResolveToolCallOpenActionDeps;
}

function resolveOpenHandler(input: ResolveToolCallOpenActionInput): (() => void) | null {
  const { target, host, deps } = input;
  if (!target || !host) return null;

  switch (target.kind) {
    case "agent":
      return () => {
        deps.navigateToAgent({ serverId: host, agentId: target.id, pin: true });
      };
    case "workspace":
      return () => {
        deps.navigateToWorkspace({ serverId: host, workspaceId: target.id });
      };
    case "terminal":
      return resolveTerminalOpenHandler(input, target, host);
    case "schedule":
      return () => {
        deps.pushRoute(buildSchedulesRoute({ serverId: host, scheduleId: target.id }));
      };
    case "pull_request":
      if (classifyLink(target.id).kind === "block") return null;
      return () => {
        void deps.openExternalUrl(target.id);
      };
    case "browser":
      return resolveBrowserOpenHandler(input, target, host);
    case "task":
      return resolveTaskOpenHandler(input, target, host);
    case "file": {
      const onOpenFilePath = input.onOpenFilePath;
      return onOpenFilePath ? () => onOpenFilePath(target.id) : null;
    }
  }
}

function resolveTerminalOpenHandler(
  input: ResolveToolCallOpenActionInput,
  target: ToolCallOpenTarget,
  host: string,
): (() => void) | null {
  const workspaceId = resolveOpenableTerminalWorkspaceId({
    terminalId: target.id,
    targetWorkspaceId: target.workspaceId,
    targetCwd: target.cwd,
    workspaces: input.workspaces,
    terminalSnapshots: input.terminalSnapshots ?? [],
    layoutTabWorkspaceId: input.layoutTabWorkspaceId ?? null,
  });
  if (!workspaceId) return null;
  return () => {
    input.deps.navigateToWorkspace({
      serverId: host,
      workspaceId,
      target: { kind: "terminal", terminalId: target.id },
    });
  };
}

function resolveBrowserOpenHandler(
  input: ResolveToolCallOpenActionInput,
  target: ToolCallOpenTarget,
  host: string,
): (() => void) | null {
  if (input.serverBrowserTabWorkspaceId) {
    const workspaceId = input.serverBrowserTabWorkspaceId;
    return () => {
      input.deps.navigateToWorkspace({
        serverId: host,
        workspaceId,
        target: { kind: "server_browser", browserId: target.id },
      });
    };
  }
  if (!input.isDesktopApp || !input.desktopBrowserExists) return null;
  const workspaceId = input.layoutTabWorkspaceId ?? target.workspaceId ?? input.currentWorkspaceId;
  if (!workspaceId) return null;
  return () => {
    input.deps.navigateToWorkspace({
      serverId: host,
      workspaceId,
      target: { kind: "browser", browserId: target.id },
    });
  };
}

function resolveTaskOpenHandler(
  input: ResolveToolCallOpenActionInput,
  target: ToolCallOpenTarget,
  host: string,
): () => void {
  const fallbackProjectId = input.currentWorkspaceId
    ? (input.workspaces?.get(input.currentWorkspaceId)?.projectId ?? undefined)
    : undefined;
  const projectId = target.projectId ?? fallbackProjectId;
  const project = projectId ? input.projects?.get(projectId) : undefined;
  const displayName = project
    ? (project.projectCustomName ?? project.projectDisplayName)
    : undefined;
  return () => {
    input.deps.pushRoute(
      buildBacklogRoute({
        serverId: host,
        ...(projectId ? { projectId } : {}),
        ...(displayName ? { displayName } : {}),
        taskId: target.id,
      }),
    );
  };
}

/**
 * Pure resolver for a tool row's trailing open button. Keeps target lookup, gone-state checks,
 * and navigation dispatch testable without mounting React Native or Expo Router.
 */
export function resolveToolCallOpenAction(
  input: ResolveToolCallOpenActionInput,
): ResolvedToolCallOpenAction | null {
  const { target, host, hostConnected } = input;
  if (!target || !host || !hostConnected) return null;
  const onOpen = resolveOpenHandler(input);
  if (!onOpen) return null;
  return {
    kind: target.kind,
    labelKey: OPEN_TARGET_LABEL_KEYS[target.kind],
    testID: `tool-call-open-${target.kind.replace(/_/g, "-")}`,
    onOpen,
  };
}

function findWorkspaceIdByCwd(
  workspaces: ReadonlyMap<string, WorkspaceDescriptor> | undefined,
  cwd: string | null | undefined,
): string | undefined {
  if (!workspaces || !cwd) return undefined;
  const normalized = normalizeWorkspacePath(cwd);
  if (!normalized) return undefined;
  for (const workspace of workspaces.values()) {
    if (workspace.workspaceDirectory === normalized) {
      return workspace.id;
    }
  }
  return undefined;
}

function hasLoadedTerminalSnapshotForWorkspace(input: {
  snapshot: TerminalQuerySnapshot;
  workspaceId: string;
  workspaceDirectory: string | undefined;
}): boolean {
  if (input.snapshot.workspaceId && input.snapshot.workspaceId === input.workspaceId) {
    return true;
  }
  if (!input.workspaceDirectory) return false;
  const snapshotDir = normalizeWorkspacePath(
    input.snapshot.workspaceDirectory ?? input.snapshot.data.cwd,
  );
  return Boolean(snapshotDir && snapshotDir === input.workspaceDirectory);
}

function resolveOpenableTerminalWorkspaceId(input: {
  terminalId: string;
  targetWorkspaceId: string | undefined;
  targetCwd: string | undefined;
  workspaces: ReadonlyMap<string, WorkspaceDescriptor> | undefined;
  terminalSnapshots: readonly TerminalQuerySnapshot[];
  layoutTabWorkspaceId: string | null;
}): string | null {
  for (const snapshot of input.terminalSnapshots) {
    if (!snapshot.data.terminals.some((entry) => entry.id === input.terminalId)) continue;
    const workspaceId =
      snapshot.workspaceId ??
      findWorkspaceIdByCwd(input.workspaces, snapshot.workspaceDirectory ?? snapshot.data.cwd);
    if (workspaceId) return workspaceId;
  }

  if (input.workspaces) {
    for (const workspace of input.workspaces.values()) {
      if (
        workspace.scripts.some(
          (script) => script.terminalId === input.terminalId && script.lifecycle === "running",
        )
      ) {
        return workspace.id;
      }
    }
  }

  const candidateWorkspaceId =
    input.targetWorkspaceId ??
    findWorkspaceIdByCwd(input.workspaces, input.targetCwd) ??
    input.layoutTabWorkspaceId ??
    undefined;

  if (!candidateWorkspaceId) return null;

  const workspaceDirectory = input.workspaces?.get(candidateWorkspaceId)?.workspaceDirectory;
  const refutedByLoadedQuery = input.terminalSnapshots.some((snapshot) =>
    hasLoadedTerminalSnapshotForWorkspace({
      snapshot,
      workspaceId: candidateWorkspaceId,
      workspaceDirectory,
    }),
  );
  if (refutedByLoadedQuery) return null;

  return candidateWorkspaceId;
}
