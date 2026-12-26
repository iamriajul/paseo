// Session insights in the real app, against a real Claude Code on a local stub of the Messages
// API. The session's past is a journal written for the test, so it spans hours without waiting.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PromptCacheHistoryEntry } from "@getpaseo/protocol/agent-cache-warm";
import { expect, test as base } from "../support/fixtures";
import {
  type ClaudeMessagesStub,
  startClaudeMessagesStub,
} from "../support/helpers/claude-messages-stub";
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

const MINUTE = 60_000;
/** The shortest nameable slot that fits thirty hours into the desktop chart. */
const SLOT = 30 * MINUTE;

/** Requests every ten minutes for thirty hours, growing 5k each, with one miss in the middle. */
function pastRequests(endMs: number): PromptCacheHistoryEntry[] {
  const count = 180;
  return Array.from({ length: count }, (_, index) => {
    const input = 50_000 + index * 5_000;
    const missed = index === 90;
    const read = index === 0 || missed ? 0 : input - 5_000;
    return {
      at: new Date(endMs - (count - index) * 10 * MINUTE).toISOString(),
      kind: index % 6 === 0 ? "turn" : "request",
      readTokens: read,
      writeTokens: input - read,
      uncachedTokens: 0,
      gapMs: index === 0 ? null : 10 * MINUTE,
      writeTtl: "1h",
      model: "claude-haiku-5-5",
      ...(index === 0 ? {} : { previousInputTokens: input - 5_000 }),
    } satisfies PromptCacheHistoryEntry;
  });
}

test("Session insights shows a day of work over time, and a chosen moment's requests", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const home = process.env.E2E_PASEO_HOME;
  if (!home) throw new Error("E2E_PASEO_HOME not set");
  const workspace = await seedWorkspace({ repoPrefix: "session-insights-" });
  try {
    const agent = await workspace.client.createAgent({
      provider: "claude",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Reports export",
      model: "claude-haiku-5-5",
      modeId: "bypassPermissions",
      featureValues: { prompt_cache_ttl: "1h" },
      initialPrompt: "Start",
    });
    await workspace.client.waitForFinish(agent.id, 60_000);
    const requests = pastRequests(Date.now() - 5 * MINUTE);
    await mkdir(path.join(home, "prompt-cache"), { recursive: true });
    await writeFile(
      path.join(home, "prompt-cache", `${agent.id}.jsonl`),
      requests.map((entry) => `${JSON.stringify({ type: "request", ...entry })}\n`).join(""),
    );

    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId: agent.id });
    await page.getByTestId("prompt-cache-pill").first().click();
    await page.getByTestId("prompt-cache-open-insights").click();

    await test.step("the whole session, its miss first in the list", async () => {
      await expect(page.getByTestId("prompt-cache-insights-misses")).toHaveText("1");
      await expect(page.getByTestId("session-insights-peak-context")).toHaveText("945k");
      await expect(page.getByTestId("session-insights-lane-messages")).toBeVisible();
      await expect(page.getByTestId("session-insights-requests")).toContainText("Requests · 1");
    });

    await test.step("a range narrows every figure", async () => {
      await page.getByTestId("session-insights-range-1h").click();
      await expect(page.getByTestId("prompt-cache-insights-misses")).toHaveText("0");
      await page.getByTestId("session-insights-range-all").click();
      await expect(page.getByTestId("prompt-cache-insights-misses")).toHaveText("1");
    });

    await test.step("a chosen bar lists its own requests, and zooms into it", async () => {
      const missMs = Date.parse(requests[90]!.at);
      const firstMs = Date.parse(requests[0]!.at);
      const index = Math.floor(missMs / SLOT) - Math.floor(firstMs / SLOT);
      await page.getByTestId(`session-insights-bar-${index}`).click();
      await expect(page.getByTestId("session-insights-detail")).toContainText("Misses 1");
      await expect(page.getByTestId("session-insights-requests")).toContainText("Requests · 3");
      await page.getByTestId("session-insights-zoom-in").click();
      await expect(page.getByTestId("session-insights-worked")).toBeVisible();
      await expect(page.getByTestId("prompt-cache-insights-misses")).toHaveText("1");
      await page.getByTestId("prompt-cache-insights-zoom-out").click();
      await expect(page.getByTestId("prompt-cache-insights-zoom-out")).toHaveCount(0);
    });
  } finally {
    await workspace.cleanup();
  }
});
