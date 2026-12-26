import { describe, expect, it, vi } from "vitest";
import type { ProjectDescriptor, WorkspaceDescriptor } from "@/stores/session-store";
import { resolveToolCallOpenAction } from "./open-target-action";

function workspace(
  id: string,
  workspaceDirectory: string,
  overrides: Partial<WorkspaceDescriptor> = {},
): WorkspaceDescriptor {
  return {
    id,
    createdAt: null,
    lastUserMessageAt: null,
    projectId: "prj_1",
    projectDisplayName: "Paseo",
    projectRootPath: "/repo",
    workspaceDirectory,
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    ...overrides,
  };
}

function project(projectId: string, projectDisplayName: string): ProjectDescriptor {
  return {
    projectId,
    projectDisplayName,
    projectCustomName: null,
    projectRootPath: "/repo",
    projectKind: "git",
  };
}

function noopDeps(
  overrides: Partial<Parameters<typeof resolveToolCallOpenAction>[0]["deps"]> = {},
) {
  return {
    navigateToAgent: vi.fn(() => "/"),
    navigateToWorkspace: vi.fn(() => "/"),
    pushRoute: vi.fn(),
    openExternalUrl: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("resolveToolCallOpenAction", () => {
  it("returns null when the host is disconnected or missing", () => {
    expect(
      resolveToolCallOpenAction({
        target: { kind: "agent", id: "agt_1" },
        host: "srv_1",
        hostConnected: false,
        deps: noopDeps(),
      }),
    ).toBeNull();
  });

  it("opens agents with pin=true and workspaces via navigateToWorkspace", () => {
    const navigateToAgent = vi.fn(() => "/h/srv_1/workspace/wks_1");
    const navigateToWorkspace = vi.fn(() => "/h/srv_1/workspace/wks_1");

    const agentAction = resolveToolCallOpenAction({
      target: { kind: "agent", id: "agt_1" },
      host: "srv_1",
      hostConnected: true,
      deps: noopDeps({ navigateToAgent }),
    });
    expect(agentAction).toMatchObject({
      kind: "agent",
      labelKey: "message.actions.openAgent",
      testID: "tool-call-open-agent",
    });
    agentAction?.onOpen();
    expect(navigateToAgent).toHaveBeenCalledWith({
      serverId: "srv_1",
      agentId: "agt_1",
      pin: true,
    });

    const workspaceAction = resolveToolCallOpenAction({
      target: { kind: "workspace", id: "wks_2" },
      host: "srv_1",
      hostConnected: true,
      deps: noopDeps({ navigateToWorkspace }),
    });
    expect(workspaceAction).toMatchObject({
      kind: "workspace",
      labelKey: "message.actions.openWorkspace",
      testID: "tool-call-open-workspace",
    });
    workspaceAction?.onOpen();
    expect(navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "srv_1",
      workspaceId: "wks_2",
    });
  });

  it("resolves terminal workspace from cached terminal list, cwd, or running scripts, and hides closed terminals", () => {
    const navigateToWorkspace = vi.fn(() => "/h/srv_1/workspace/wks_1");
    const workspaces = new Map([
      ["wks_1", workspace("wks_1", "/repo/ws-1")],
      [
        "wks_2",
        workspace("wks_2", "/repo/ws-2", {
          scripts: [
            {
              scriptName: "dev",
              type: "service",
              hostname: "localhost",
              port: 3000,
              proxyUrl: null,
              lifecycle: "running",
              health: "healthy",
              exitCode: null,
              terminalId: "term_script",
            },
          ],
        }),
      ],
    ]);

    const fromCache = resolveToolCallOpenAction({
      target: { kind: "terminal", id: "term_live" },
      host: "srv_1",
      hostConnected: true,
      workspaces,
      terminalSnapshots: [
        {
          workspaceDirectory: "/repo/ws-1",
          workspaceId: "wks_1",
          data: {
            requestId: "r1",
            cwd: "/repo/ws-1",
            terminals: [{ id: "term_live", name: "zsh" }],
          },
        },
      ],
      deps: noopDeps({ navigateToWorkspace }),
    });
    expect(fromCache?.testID).toBe("tool-call-open-terminal");
    fromCache?.onOpen();
    expect(navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "srv_1",
      workspaceId: "wks_1",
      target: { kind: "terminal", terminalId: "term_live" },
    });

    expect(
      resolveToolCallOpenAction({
        target: { kind: "terminal", id: "term_closed", cwd: "/repo/ws-1" },
        host: "srv_1",
        hostConnected: true,
        workspaces,
        terminalSnapshots: [
          {
            workspaceDirectory: "/repo/ws-1",
            workspaceId: "wks_1",
            data: { requestId: "r1", cwd: "/repo/ws-1", terminals: [] },
          },
        ],
        deps: noopDeps(),
      }),
    ).toBeNull();

    const fromScript = resolveToolCallOpenAction({
      target: { kind: "terminal", id: "term_script", workspaceId: "wks_2" },
      host: "srv_1",
      hostConnected: true,
      workspaces,
      deps: noopDeps({ navigateToWorkspace }),
    });
    expect(fromScript?.labelKey).toBe("message.actions.openTerminal");
  });

  it("opens schedules, pull requests, tasks, and files", () => {
    const pushRoute = vi.fn();
    const openExternalUrl = vi.fn(async () => {});
    const onOpenFilePath = vi.fn();
    const projects = new Map([["prj_1", project("prj_1", "Paseo")]]);

    const scheduleAction = resolveToolCallOpenAction({
      target: { kind: "schedule", id: "sch_1" },
      host: "srv_1",
      hostConnected: true,
      deps: noopDeps({ pushRoute }),
    });
    expect(scheduleAction?.labelKey).toBe("message.actions.openSchedule");
    scheduleAction?.onOpen();
    expect(pushRoute).toHaveBeenCalledWith("/schedules?serverId=srv_1&scheduleId=sch_1");

    const prAction = resolveToolCallOpenAction({
      target: { kind: "pull_request", id: "https://github.com/org/repo/pull/42" },
      host: "srv_1",
      hostConnected: true,
      deps: noopDeps({ openExternalUrl }),
    });
    expect(prAction?.labelKey).toBe("message.actions.openPullRequest");
    prAction?.onOpen();
    expect(openExternalUrl).toHaveBeenCalledWith("https://github.com/org/repo/pull/42");

    expect(
      resolveToolCallOpenAction({
        target: { kind: "pull_request", id: "javascript:alert(1)" },
        host: "srv_1",
        hostConnected: true,
        deps: noopDeps(),
      }),
    ).toBeNull();

    const taskAction = resolveToolCallOpenAction({
      target: { kind: "task", id: "tsk_1", projectId: "prj_1" },
      host: "srv_1",
      hostConnected: true,
      projects,
      deps: noopDeps({ pushRoute }),
    });
    expect(taskAction?.labelKey).toBe("message.actions.openTask");
    taskAction?.onOpen();
    expect(pushRoute).toHaveBeenCalledWith(
      "/backlog?serverId=srv_1&projectId=prj_1&name=Paseo&taskId=tsk_1",
    );

    const fileAction = resolveToolCallOpenAction({
      target: { kind: "file", id: "/tmp/generated.png" },
      host: "srv_1",
      hostConnected: true,
      onOpenFilePath,
      deps: noopDeps(),
    });
    expect(fileAction?.labelKey).toBe("message.actions.openFile");
    fileAction?.onOpen();
    expect(onOpenFilePath).toHaveBeenCalledWith("/tmp/generated.png");

    expect(
      resolveToolCallOpenAction({
        target: { kind: "file", id: "/tmp/generated.png" },
        host: "srv_1",
        hostConnected: true,
        deps: noopDeps(),
      }),
    ).toBeNull();
  });

  it("opens server or desktop browser tabs when live and hides closed tabs", () => {
    const navigateToWorkspace = vi.fn(() => "/h/srv_1/workspace/wks_1");

    const serverTab = resolveToolCallOpenAction({
      target: { kind: "browser", id: "br_srv" },
      host: "srv_1",
      hostConnected: true,
      serverBrowserTabWorkspaceId: "wks_1",
      deps: noopDeps({ navigateToWorkspace }),
    });
    expect(serverTab?.labelKey).toBe("message.actions.openBrowser");
    serverTab?.onOpen();
    expect(navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "srv_1",
      workspaceId: "wks_1",
      target: { kind: "server_browser", browserId: "br_srv" },
    });

    const desktopTab = resolveToolCallOpenAction({
      target: { kind: "browser", id: "br_desk" },
      host: "srv_1",
      hostConnected: true,
      desktopBrowserExists: true,
      isDesktopApp: true,
      layoutTabWorkspaceId: "wks_2",
      deps: noopDeps({ navigateToWorkspace }),
    });
    desktopTab?.onOpen();
    expect(navigateToWorkspace).toHaveBeenCalledWith({
      serverId: "srv_1",
      workspaceId: "wks_2",
      target: { kind: "browser", browserId: "br_desk" },
    });

    expect(
      resolveToolCallOpenAction({
        target: { kind: "browser", id: "br_closed", workspaceId: "wks_1" },
        host: "srv_1",
        hostConnected: true,
        desktopBrowserExists: false,
        serverBrowserTabWorkspaceId: null,
        isDesktopApp: true,
        deps: noopDeps(),
      }),
    ).toBeNull();
  });
});
