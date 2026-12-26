import path from "node:path";
import { onTestFinished, describe, expect, it } from "vitest";
import type { PromptCacheHistoryEntry } from "@getpaseo/protocol/agent-cache-warm";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { nextTestDatabasePath } from "../../test-utils/test-database-path.js";
import type { AgentTimelineItem } from "../agent-sdk-types.js";
import { PromptCacheJournal } from "../prompt-cache-journal.js";
import { createStoredAgentTimeline, type TimelineEntry } from "../timeline/index.js";
import { openTestTimelineDatabase } from "../timeline/testing.js";
import { SessionInsightsReader } from "./index.js";

const AGENT = "agent";
const T0 = Date.parse("2026-11-06T09:00:00.000Z");
const at = (second: number) => new Date(T0 + second * 1_000).toISOString();

function entry(second: number, item: AgentTimelineItem): TimelineEntry {
  return { item, timestamp: at(second) };
}

function shell(callId: string, status: "running" | "completed", output = ""): AgentTimelineItem {
  return {
    type: "tool_call",
    callId,
    name: "Bash",
    status,
    error: null,
    detail: { type: "shell", command: `run ${callId}`, output },
  };
}

function request(second: number, tokens: number, first = false): PromptCacheHistoryEntry {
  return {
    at: at(second),
    kind: first ? "turn" : "request",
    readTokens: tokens,
    writeTokens: 0,
    uncachedTokens: 0,
    gapMs: first ? null : 1_000,
    ...(first ? {} : { previousInputTokens: tokens }),
  };
}

async function open(options: { readBudgetMs?: number } = {}) {
  const databaseFile = nextTestDatabasePath();
  const timeline = createStoredAgentTimeline(openTestTimelineDatabase(databaseFile));
  const journal = new PromptCacheJournal({
    directory: path.join(path.dirname(databaseFile), `${path.basename(databaseFile)}-journal`),
    logger: createTestLogger(),
  });
  const reader = new SessionInsightsReader({ databaseFile, ...options });
  onTestFinished(() => reader.close());
  await timeline.create({ agentId: AGENT }, {});
  return {
    timeline,
    journal,
    summary: async () =>
      reader.run<"summary">({
        kind: "summary",
        agentId: AGENT,
        journalFile: await journal.settledFile(AGENT),
        snapshot: { requests: [], compactions: [], accounts: [], warmUpStops: [] },
        cacheWindowMs: 300_000,
        maxSlots: 40,
        busy: false,
      }),
  };
}

describe("SessionInsightsReader", () => {
  it("joins the stored chat and the journal, and follows both as they grow", async () => {
    const { timeline, journal, summary } = await open();
    expect(await summary()).toBeNull();

    await timeline.append({ agentId: AGENT }, [
      entry(0, { type: "user_message", text: "<context>\nFix the build", messageId: "m1" }),
      entry(2, shell("a", "running")),
      entry(4, shell("a", "completed", "x".repeat(20_000))),
    ]);
    void journal.appendRequest({
      agentId: AGENT,
      entry: request(1, 10_000, true),
      before: undefined,
    });
    void journal.appendRequest({ agentId: AGENT, entry: request(5, 16_000), before: undefined });
    const first = await summary();
    expect(first?.totals).toMatchObject({ actions: 1, messages: 1, requests: 1 });
    expect(first?.growth.jumps[0]).toMatchObject({ source: "commands", label: "Bash: run a" });
    expect(first?.turns[0]?.prompt).toBe("Fix the build");
    expect(first?.reading).toBeUndefined();

    await timeline.append({ agentId: AGENT }, [
      entry(6, shell("b", "completed")),
      entry(7, {
        type: "tool_call",
        callId: "note",
        name: "task_notification",
        status: "completed",
        error: null,
        detail: { type: "plain_text", text: "done" },
        metadata: { synthetic: true },
      }),
    ]);
    const second = await summary();
    // A task notice is stored as a tool row, but no tool ran.
    expect(second?.totals).toMatchObject({ actions: 2, messages: 2 });
  });

  it("answers with the newest part of a long chat first, then the whole of it", async () => {
    const { timeline, summary } = await open({ readBudgetMs: 0 });
    await timeline.append(
      { agentId: AGENT },
      Array.from({ length: 4_500 }, (_, index) => entry(index, shell(`c${index}`, "completed"))),
    );
    const seen = [];
    for (let round = 0; round < 3; round += 1) {
      const insights = await summary();
      expect(insights?.session.startMs).toBe(T0);
      seen.push([insights?.totals.actions, insights?.reading?.readFromMs]);
    }
    expect(seen).toEqual([
      [2_000, T0 + 2_500_000],
      [4_000, T0 + 500_000],
      [4_500, undefined],
    ]);
  });
});
