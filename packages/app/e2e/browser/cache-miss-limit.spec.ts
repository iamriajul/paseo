// The cache miss limit in the real app, against a real Claude Code that talks to a local stub of
// the Messages API: no model, gateway or account. The stub decides whether a request finds its
// context in the cache, so the test makes the agent miss.
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test as base } from "../support/fixtures";
import {
  type ClaudeMessagesStub,
  startClaudeMessagesStub,
} from "../support/helpers/claude-messages-stub";
import { gotoAppShell, openSettings } from "../support/helpers/app";
import { openHostSection, openSettingsHost } from "../support/helpers/settings";
import { getServerId } from "../support/helpers/server-id";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";

const test = base.extend<
  object,
  { claudeStub: ClaudeMessagesStub; e2eDaemonEnvironment: Record<string, string> }
>({
  claudeStub: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads fixture needs from the pattern
    async ({}, provide) => {
      const stub = await startClaudeMessagesStub();
      try {
        await provide(stub);
      } finally {
        await stub.close();
      }
    },
    { scope: "worker" },
  ],
  e2eDaemonEnvironment: [
    async ({ claudeStub }, provide) => {
      await provide(claudeStub.environment);
    },
    { scope: "worker" },
  ],
});

const LIMIT = 2;

function composer(page: Page): Locator {
  return page.getByRole("textbox", { name: /Message agent/ }).first();
}

async function shot(target: Page | Locator, name: string): Promise<void> {
  const directory = process.env.PASEO_QA_SCREENSHOT_DIR;
  if (!directory) return;
  // Panels fade in, and a shot of one mid-fade shows nothing.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await target.screenshot({ path: path.join(directory, `${name}.png`) });
}

const reached = (stub: ClaudeMessagesStub, text: string) =>
  stub.requests.some((request) => stub.lastUserText(request).includes(text));

async function expectReached(stub: ClaudeMessagesStub, text: string): Promise<void> {
  await expect.poll(() => reached(stub, text), { timeout: 60_000 }).toBe(true);
}

for (const viewport of [
  { name: "desktop", size: { width: 1440, height: 900 } },
  { name: "phone", size: { width: 390, height: 844 } },
]) {
  test.describe(`${viewport.name} width`, () => {
    test.use({ viewport: viewport.size });

    test("an agent over the limit is stopped, keeps a refused message, and runs again after Clear", async ({
      page,
      claudeStub,
    }) => {
      test.setTimeout(180_000);
      const workspace = await seedWorkspace({ repoPrefix: "cache-miss-limit-" });
      const { client } = workspace;
      // One stub serves both widths, so each looks for its own message.
      const refused = `please carry on, ${viewport.name}`;
      try {
        claudeStub.promptCache = "warm";
        await client.patchDaemonConfig({ cacheMissLimit: LIMIT });
        const start = (title: string, labels?: Record<string, string>) =>
          client.createAgent({
            provider: "claude",
            cwd: workspace.repoPath,
            workspaceId: workspace.workspaceId,
            title,
            model: "claude-haiku-5-5",
            modeId: "bypassPermissions",
            featureValues: { prompt_cache_ttl: "1h" },
            initialPrompt: `Start ${title}`,
            ...(labels ? { labels } : {}),
          });
        const agent = await start("Release notes");
        await client.waitForFinish(agent.id, 60_000);
        const child = await start("Changelog reader", { "paseo.parent-agent-id": agent.id });
        await client.waitForFinish(child.id, 60_000);

        await test.step("the misses block it, and Paseo compacts it once", async () => {
          claudeStub.promptCache = "cold";
          await client.sendAgentMessage(child.id, "one miss for the child");
          await client.waitForFinish(child.id, 60_000);
          await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });
          for (let miss = 1; miss <= LIMIT + 1; miss++) {
            await client.sendAgentMessage(agent.id, `question ${miss}`);
            if (miss <= LIMIT) await client.waitForFinish(agent.id, 60_000);
          }
          const banner = page.getByTestId("cache-miss-limit-banner");
          await expect(banner).toContainText(`Stopped after ${LIMIT + 1} cache misses`, {
            timeout: 60_000,
          });
          await expect(banner).toContainText("compacted once", { timeout: 60_000 });
          await shot(page, `${viewport.name}-blocked`);
        });

        await test.step("a refused message stays in the composer and reaches nobody", async () => {
          await composer(page).fill(refused);
          await composer(page).press("Enter");
          await expect(composer(page)).toHaveValue(refused);
          await expect(page.getByText("Not sent. This agent is stopped")).toBeVisible();
          await shot(page, `${viewport.name}-refused`);
          await expect(
            client.sendAgentMessage(agent.id, `from a script, ${viewport.name}`),
          ).rejects.toThrow(/only the user can lift this/);
          expect(reached(claudeStub, refused)).toBe(false);
          expect(reached(claudeStub, `from a script, ${viewport.name}`)).toBe(false);
        });

        await test.step("Clear lets the message through", async () => {
          claudeStub.promptCache = "warm";
          await page.getByTestId("cache-miss-limit-clear").click();
          await expect(page.getByTestId("cache-miss-limit-banner")).toHaveCount(0);
          await composer(page).press("Enter");
          await expectReached(claudeStub, refused);
        });

        await test.step("the subagents list shows the child's red miss count", async () => {
          await page.getByTestId("subagents-track-header").first().click();
          const count = page.getByTestId(`subagents-track-row-cache-misses-${child.id}`);
          await expect(count).toHaveText("1");
          await shot(page, `${viewport.name}-subagents`);
        });
      } finally {
        await workspace.cleanup();
      }
    });
  });
}

test("the limit and the size to compact from are set in Host settings", async ({ page }) => {
  const workspace = await seedWorkspace({ repoPrefix: "cache-miss-limit-settings-" });
  const stored = async () => (await workspace.client.getDaemonConfig()).config;
  try {
    await workspace.client.patchDaemonConfig({
      cacheMissLimitEnabled: true,
      cacheMissLimit: 10,
      cacheAutoCompact: true,
    });
    await gotoAppShell(page);
    await openSettings(page);
    await openSettingsHost(page, getServerId());
    await openHostSection(page, getServerId(), "tools");
    const card = page.getByTestId("host-page-cache-miss-limit-card");
    await expect(card).toBeVisible();
    await page.getByTestId("host-page-cacheMissLimit-20").click();
    await expect.poll(async () => (await stored()).cacheMissLimit).toBe(20);
    await page.getByTestId("host-page-cacheAutoCompactMinTokens-300000").click();
    await expect.poll(async () => (await stored()).cacheAutoCompactMinTokens).toBe(300_000);
    await shot(card, "settings-miss-limit");
    await shot(page.getByTestId("host-page-cache-auto-compact-size-card"), "settings-compact-size");

    await page.getByTestId("host-page-cache-miss-limit-switch").click();
    await expect.poll(async () => (await stored()).cacheMissLimitEnabled).toBe(false);
    await expect(page.getByTestId("host-page-cache-miss-limit")).toHaveCount(0);
  } finally {
    await workspace.client.patchDaemonConfig({ cacheMissLimitEnabled: true, cacheMissLimit: 10 });
    await workspace.cleanup();
  }
});
