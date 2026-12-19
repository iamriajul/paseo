import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { i18n } from "@/i18n/i18next";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { SidebarWorkspaceRowFrame } from "./sidebar-workspace-row-content";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const rowContainer = document.createElement("div");
document.body.appendChild(rowContainer);
const rowRoot = createRoot(rowContainer);

afterEach(() => {
  act(() => {
    rowRoot.render(null);
  });
});

function makeWorkspace(): SidebarWorkspaceEntry {
  return {
    workspaceKey: "srv-1:ws-1",
    serverId: "srv-1",
    workspaceId: "ws-1",
    projectViewKey: "prj-1",
    projectName: "Project 1",
    projectRootPath: "/repo/prj-1",
    workspaceDirectory: "/repo/prj-1/ws-1",
    workspaceDirectoryLabel: "ws-1",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "ws-1",
    title: null,
    currentBranch: null,
    statusBucket: "done",
    statusEnteredAt: null,
    waitingOn: 0,
    heartbeatCount: 0,
    createdAt: null,
    lastUserMessageAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
  };
}

describe("SidebarWorkspaceRowFrame", () => {
  it("ignores touch pointerenter/pointerleave events and bypasses WorkspaceHoverCard when compact", async () => {
    const workspace = makeWorkspace();
    const states: boolean[] = [];

    await act(async () => {
      rowRoot.render(
        <I18nextProvider i18n={i18n}>
          <SafeAreaProvider>
            <CompactViewportContext.Provider value={true}>
              <View testID="frame-host">
                <SidebarWorkspaceRowFrame workspace={workspace}>
                  {({ isHovered, hoverHandlers }) => {
                    states.push(isHovered);
                    return (
                      <View
                        testID="row-hover-target"
                        data-hovered={isHovered ? "true" : "false"}
                        {...hoverHandlers}
                      />
                    );
                  }}
                </SidebarWorkspaceRowFrame>
              </View>
            </CompactViewportContext.Provider>
          </SafeAreaProvider>
        </I18nextProvider>,
      );
    });

    const host = document.querySelector<HTMLElement>('[data-testid="frame-host"]');
    const target = document.querySelector<HTMLElement>('[data-testid="row-hover-target"]');
    expect(host).not.toBeNull();
    expect(target).not.toBeNull();
    // WorkspaceHoverCard bypassed when revealsWithoutHover is true: row-hover-target is direct child of frame-host.
    expect(target?.parentElement).toBe(host);
    expect(states[states.length - 1]).toBe(false);

    await act(async () => {
      target?.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }),
      );
    });
    expect(states[states.length - 1]).toBe(false);

    await act(async () => {
      target?.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
      );
    });
    expect(states[states.length - 1]).toBe(true);

    // Touch leave must not clear an active mouse hover.
    await act(async () => {
      target?.dispatchEvent(
        new PointerEvent("pointerout", { bubbles: true, pointerType: "touch" }),
      );
    });
    expect(states[states.length - 1]).toBe(true);

    await act(async () => {
      target?.dispatchEvent(
        new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse" }),
      );
    });
    expect(states[states.length - 1]).toBe(false);
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { BackgroundTaskDescriptorPayload } from "@getpaseo/protocol/messages";
import { useBackgroundTaskStore } from "@/background-tasks/store";
import { createSidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { seedSessionWorkspaces } from "@/test/seed-session";
import { SidebarWorkspaceRowContent } from "./sidebar-workspace-row-content";

// The row's menus reach the toast host, which imports `ToastAndroid`; react-native-web has none.
vi.mock("@/components/toast-host", () => ({
  TOAST_FADE_MS: 140,
  useToastHost: () => ({ api: {}, toast: null, dismiss: () => {} }),
  ToastViewport: () => null,
}));

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

const SERVER_ID = "row-background-task";
const WORKSPACE_ID = "ws-background";
const AGENT_ID = "agent-background";

const descriptor: WorkspaceDescriptor = {
  createdAt: null,
  lastUserMessageAt: null,
  id: WORKSPACE_ID,
  projectId: "project-background",
  projectDisplayName: "Project",
  projectRootPath: "/repo/project-background",
  workspaceDirectory: "/repo/project-background/ws-background",
  projectKind: "git",
  workspaceKind: "worktree",
  name: "feature",
  status: "done",
  statusEnteredAt: null,
  archivingAt: null,
  diffStat: null,
  scripts: [],
};

const runningTask: BackgroundTaskDescriptorPayload = {
  taskId: "task-1",
  parentAgentId: AGENT_ID,
  type: "bash",
  description: "npm run dev",
  status: "running",
  updatedAt: "2026-11-07T00:00:00.000Z",
};

const mounted: { root: Root; container: HTMLDivElement }[] = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  useBackgroundTaskStore.setState({ tasks: new Map() });
});

function seedWorkspaceWithRunningBackgroundTask(): void {
  useSessionStore.getState().initializeSession(SERVER_ID, null as unknown as DaemonClient);
  seedSessionWorkspaces(SERVER_ID, new Map([[WORKSPACE_ID, descriptor]]));
  useSessionStore.setState((state) => {
    const session = state.sessions[SERVER_ID];
    if (!session) throw new Error("initializeSession did not create the session");
    return {
      sessions: {
        ...state.sessions,
        [SERVER_ID]: {
          ...session,
          workspaceAgentActivity: new Map([
            [WORKSPACE_ID, { agentId: AGENT_ID, status: "done", enteredAt: null }],
          ]),
        },
      },
    };
  });
  useBackgroundTaskStore.getState().replaceList(SERVER_ID, AGENT_ID, [runningTask]);
}

function mountRow(): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient();
  const workspace = createSidebarWorkspaceEntry({ serverId: SERVER_ID, workspace: descriptor });
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <SidebarWorkspaceRowContent
          workspace={workspace}
          backdrop="surfaceSidebar"
          isHovered={false}
          isLoading={false}
        />
      </QueryClientProvider>,
    ),
  );
  mounted.push({ root, container });
  return container;
}

describe("SidebarWorkspaceRowContent on web", () => {
  it("turns the background-task ring with a Web Animation", () => {
    seedWorkspaceWithRunningBackgroundTask();
    const container = mountRow();

    const indicator = container.querySelector(
      '[data-testid="workspace-status-indicator-background-running"]',
    );
    expect(indicator).toBeInstanceOf(HTMLElement);
    const running = (indicator as HTMLElement)
      .getAnimations({ subtree: true })
      .filter((animation) => animation.playState === "running");
    expect(running).toHaveLength(1);
  });
});
