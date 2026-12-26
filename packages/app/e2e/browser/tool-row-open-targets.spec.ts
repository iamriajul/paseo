import type { Locator, Page, TestInfo } from "@playwright/test";
import { test, expect } from "../support/fixtures";
import {
  readScrollMetrics,
  scrollChatAwayFromBottom,
} from "../support/helpers/agent-bottom-anchor";
import { expectComposerVisible } from "../support/helpers/composer";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { createWsFrameAssembler, sendWsFrames } from "../support/helpers/ws-frames";

interface StoredToolVariant {
  name: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
}

async function interceptStoredToolRows(
  page: Page,
  agentId: string,
  variants: readonly StoredToolVariant[],
): Promise<void> {
  const assemble = createWsFrameAssembler();
  await page.routeWebSocket(daemonWsRoutePattern(), (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const assembled = assemble(message);
      if (!assembled) return;
      if (!assembled.text) {
        sendWsFrames(ws, assembled.frames);
        return;
      }
      let envelope: {
        message?: {
          type?: unknown;
          payload?: {
            agentId?: unknown;
            entries?: Array<{
              item?: {
                type?: unknown;
                name?: unknown;
                status?: unknown;
                detail?: Record<string, unknown>;
              };
            }>;
          };
        };
      };
      try {
        envelope = JSON.parse(assembled.text);
      } catch {
        sendWsFrames(ws, assembled.frames);
        return;
      }
      if (
        envelope.message?.type === "fetch_agent_timeline_response" &&
        envelope.message.payload?.agentId === agentId &&
        Array.isArray(envelope.message.payload.entries)
      ) {
        let index = 0;
        for (const entry of envelope.message.payload.entries) {
          const item = entry.item;
          if (item?.type !== "tool_call") continue;
          const variant = variants[index % variants.length]!;
          item.name = variant.name;
          item.status = "completed";
          item.detail = {
            type: "unknown",
            input: variant.input,
            output: variant.output,
          };
          index += 1;
        }
        ws.send(JSON.stringify(envelope));
        return;
      }
      sendWsFrames(ws, assembled.frames);
    });
  });
}

async function saveCroppedShot(
  locator: Locator,
  testInfo: TestInfo,
  fileName: string,
): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  const path = testInfo.outputPath(fileName);
  await locator.screenshot({ path });
  await testInfo.attach(fileName, { path, contentType: "image/png" });
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 720 },
  { name: "phone", width: 390, height: 844 },
] as const) {
  test(`stored Claude and structuredContent create_agent / create_workspace rows open their targets (${viewport.name})`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.addInitScript(() => {
      localStorage.setItem(
        "@paseo:app-settings",
        JSON.stringify({ chatDisplay: "collapseToolCalls", autoExpandReasoning: false }),
      );
    });

    const orchestrator = await seedMockAgentWorkspace({
      repoPrefix: "open-targets-main-",
      title: "Orchestrator",
    });
    const child = await orchestrator.client.createAgent({
      provider: "mock",
      cwd: orchestrator.cwd,
      workspaceId: orchestrator.workspaceId,
      title: "Target Child Agent",
      modeId: "load-test",
      model: "e2e-fast-stream",
    });
    await orchestrator.client.sendAgentMessage(child.id, "Child chat marker");
    await orchestrator.client.waitForFinish(child.id, 30_000);

    const createdWorkspace = await orchestrator.client.createWorkspace({
      source: { kind: "worktree", cwd: orchestrator.cwd },
      title: "Destination WS",
    });
    if (!createdWorkspace.workspace) {
      throw new Error(createdWorkspace.error ?? "Failed to create destination workspace");
    }
    const destinationWorkspaceId = createdWorkspace.workspace.id;

    try {
      // Turn 1: 1 tool call (lone create_agent, Claude {output} shape)
      // Turn 2: 1 tool call (lone create_workspace, structuredContent shape)
      // Turn 3: 4 tool calls (grouped: Claude create_agent, Claude create_workspace, structuredContent create_agent, structuredContent create_workspace)
      await orchestrator.client.sendAgentMessage(
        orchestrator.agentId,
        "emit 1 tool agent stream updates",
      );
      await orchestrator.client.waitForFinish(orchestrator.agentId, 30_000);
      await orchestrator.client.sendAgentMessage(
        orchestrator.agentId,
        "emit 1 tool agent stream updates",
      );
      await orchestrator.client.waitForFinish(orchestrator.agentId, 30_000);
      await orchestrator.client.sendAgentMessage(
        orchestrator.agentId,
        "emit 4 tool agent stream updates",
      );
      await orchestrator.client.waitForFinish(orchestrator.agentId, 30_000);

      const claudeCreateAgent: StoredToolVariant = {
        name: "mcp__paseo__create_agent",
        input: {
          title: "Target Child Agent",
          provider: "claude",
          workspaceId: orchestrator.workspaceId,
        },
        output: {
          output: {
            agentId: child.id,
            type: "claude",
            status: "running",
            cwd: orchestrator.cwd,
            workspaceId: orchestrator.workspaceId,
          },
        },
      };
      const claudeCreateWorkspace: StoredToolVariant = {
        name: "mcp__paseo__create_workspace",
        input: { isolation: "worktree", title: "Destination WS" },
        output: {
          output: {
            workspaceId: destinationWorkspaceId,
            projectId: "prj_dest",
          },
        },
      };
      const structuredCreateAgent: StoredToolVariant = {
        name: "mcp__paseo__create_agent",
        input: {
          title: "Target Child Agent",
          provider: "codex",
          workspaceId: orchestrator.workspaceId,
        },
        output: {
          content: [{ type: "text", text: JSON.stringify({ agentId: child.id }) }],
          structuredContent: { agentId: child.id, status: "running" },
        },
      };
      const structuredCreateWorkspace: StoredToolVariant = {
        name: "mcp__paseo__create_workspace",
        input: { isolation: "worktree", title: "Destination WS" },
        output: {
          content: [
            { type: "text", text: JSON.stringify({ workspaceId: destinationWorkspaceId }) },
          ],
          structuredContent: { workspaceId: destinationWorkspaceId, projectId: "prj_dest" },
        },
      };

      await interceptStoredToolRows(page, orchestrator.agentId, [
        claudeCreateAgent,
        structuredCreateWorkspace,
        claudeCreateAgent,
        claudeCreateWorkspace,
        structuredCreateAgent,
        structuredCreateWorkspace,
      ]);

      await openAgentRoute(page, {
        workspaceId: orchestrator.workspaceId,
        agentId: orchestrator.agentId,
      });
      await expectComposerVisible(page, { timeout: 30_000 });

      // Lone Create agent (Claude shape) and lone Create workspace (structuredContent shape)
      const loneAgentRow = page
        .getByTestId("tool-call-badge")
        .filter({ hasText: "Create agent" })
        .first();
      const loneWorkspaceRow = page
        .getByTestId("tool-call-badge")
        .filter({ hasText: "Create workspace" })
        .first();
      await expect(loneAgentRow.getByTestId("tool-call-open-agent")).toBeVisible();
      await expect(loneWorkspaceRow.getByTestId("tool-call-open-workspace")).toBeVisible();
      const scrollMetrics = await readScrollMetrics(page);
      if (scrollMetrics.contentHeight - scrollMetrics.viewportHeight > 1) {
        await scrollChatAwayFromBottom(page, { deltaY: -10_000, minDistanceFromBottom: 1 });
      }

      if (viewport.name === "desktop") {
        await expect(loneAgentRow.getByTestId("tool-call-open-agent")).toContainText("Open agent");
        await expect(loneWorkspaceRow.getByTestId("tool-call-open-workspace")).toContainText(
          "Open workspace",
        );
      } else {
        await expect(loneAgentRow.getByTestId("tool-call-open-agent")).not.toContainText(
          "Open agent",
        );
        await expect(loneWorkspaceRow.getByTestId("tool-call-open-workspace")).not.toContainText(
          "Open workspace",
        );
      }

      await saveCroppedShot(loneAgentRow, testInfo, `lone-create-agent-${viewport.name}.png`);

      // Expanded Claude Create agent shows Result fields (desktop inline, phone sheet)
      await loneAgentRow.getByRole("button").first().click();
      await expect(page.getByText(child.id)).toBeVisible();
      if (viewport.name === "phone") {
        await page.getByTestId("tool-call-sheet-close").click();
      } else {
        await saveCroppedShot(
          loneAgentRow,
          testInfo,
          `lone-create-agent-expanded-${viewport.name}.png`,
        );
      }

      await saveCroppedShot(
        loneWorkspaceRow,
        testInfo,
        `lone-create-workspace-${viewport.name}.png`,
      );

      // Expand the tool group and verify all 4 rows inside it
      const groupRow = page.getByTestId("tool-call-group").first();
      await expect(groupRow).toBeVisible();
      await groupRow.getByRole("button").first().click();

      const groupScope =
        viewport.name === "phone" ? page.getByTestId("tool-call-group-sheet") : groupRow;
      await expect(groupScope.getByTestId("tool-call-open-agent")).toHaveCount(2);
      await expect(groupScope.getByTestId("tool-call-open-workspace")).toHaveCount(2);
      await saveCroppedShot(groupScope, testInfo, `group-expanded-${viewport.name}.png`);

      // Clicking Open agent inside the expanded group navigates to the child agent
      await groupScope.getByTestId("tool-call-open-agent").first().click();
      await expect(
        page.getByTestId("user-message").filter({ hasText: "Child chat marker" }),
      ).toBeVisible({ timeout: 15_000 });

      // Navigate back to orchestrator and click Open workspace
      await openAgentRoute(page, {
        workspaceId: orchestrator.workspaceId,
        agentId: orchestrator.agentId,
      });
      await expectComposerVisible(page, { timeout: 30_000 });
      await page
        .getByTestId("tool-call-badge")
        .filter({ hasText: "Create workspace" })
        .first()
        .getByTestId("tool-call-open-workspace")
        .click();
      await expect
        .poll(() => new URL(page.url()).pathname)
        .toContain(`/workspace/${encodeURIComponent(destinationWorkspaceId)}`);
    } finally {
      await orchestrator.cleanup();
    }
  });
}
