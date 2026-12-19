import {
  createTempDir,
  createTempDirSync,
  removeTempDirSync,
} from "../../../../test-utils/temp-dir.js";
import { mkdirSync, writeFileSync } from "node:fs";

import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { buildAgentForkContextAttachment } from "../../activity-curator.js";
import { buildProviderSwitchHandoff } from "../../provider-switch/handoff-context.js";
import { readLatestClaudeCompactionSummary } from "./compaction-summary.js";
import { claudeProjectDirSync } from "./project-dir.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = createTempDirSync("paseo-claude-compact-summary-", { cleanup: "manual" });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) removeTempDirSync(dir);
  }
});

describe("readLatestClaudeCompactionSummary", () => {
  test("reads the latest non-sidechain compaction summary from the Claude JSONL transcript", async () => {
    const root = createTempDir();
    const configDir = path.join(root, "claude-config");
    const cwd = path.join(root, "repo");
    mkdirSync(cwd, { recursive: true });
    const sessionId = "sess-compact-1";
    const transcriptFile = path.join(
      claudeProjectDirSync(cwd, { configDir }),
      `${sessionId}.jsonl`,
    );
    mkdirSync(path.dirname(transcriptFile), { recursive: true });

    const lines = [
      JSON.stringify({
        type: "user",
        isCompactSummary: true,
        isSidechain: false,
        timestamp: "2026-12-01T10:00:00.000Z",
        message: { role: "user", content: "First earlier compaction summary." },
      }),
      JSON.stringify({
        type: "user",
        isCompactSummary: true,
        isSidechain: false,
        timestamp: "2026-12-02T10:00:00.000Z",
        message: { role: "user", content: "Latest compaction summary with key decisions." },
      }),
      JSON.stringify({
        type: "user",
        isCompactSummary: true,
        isSidechain: true,
        timestamp: "2026-12-03T10:00:00.000Z",
        message: { role: "user", content: "Sidechain summary that must be ignored." },
      }),
    ];
    writeFileSync(transcriptFile, `${lines.join("\n")}\n`, "utf8");

    const latest = await readLatestClaudeCompactionSummary({ cwd, sessionId, configDir });
    expect(latest).toBe("Latest compaction summary with key decisions.");

    const beforeSecond = await readLatestClaudeCompactionSummary({
      cwd,
      sessionId,
      configDir,
      beforeTimestampMs: Date.parse("2026-12-01T12:00:00.000Z"),
    });
    expect(beforeSecond).toBe("First earlier compaction summary.");

    const withEnvConfigDir = await readLatestClaudeCompactionSummary({
      cwd,
      sessionId,
      env: { CLAUDE_CONFIG_DIR: configDir },
    });
    expect(withEnvConfigDir).toBe("Latest compaction summary with key decisions.");
  });

  test("excludes entries without a valid timestamp when beforeTimestampMs is set", async () => {
    const root = createTempDir();
    const configDir = path.join(root, "claude-config");
    const cwd = path.join(root, "repo");
    mkdirSync(cwd, { recursive: true });
    const sessionId = "sess-no-ts";
    const transcriptFile = path.join(
      claudeProjectDirSync(cwd, { configDir }),
      `${sessionId}.jsonl`,
    );
    mkdirSync(path.dirname(transcriptFile), { recursive: true });
    writeFileSync(
      transcriptFile,
      `${JSON.stringify({
        type: "user",
        isCompactSummary: true,
        message: { role: "user", content: "Summary without timestamp." },
      })}\n`,
      "utf8",
    );

    expect(
      await readLatestClaudeCompactionSummary({
        cwd,
        sessionId,
        configDir,
        beforeTimestampMs: Date.parse("2026-12-05T00:00:00.000Z"),
      }),
    ).toBeNull();
    expect(await readLatestClaudeCompactionSummary({ cwd, sessionId, configDir })).toBe(
      "Summary without timestamp.",
    );
  });

  test("caps oversized summaries and returns null when missing", async () => {
    const root = createTempDir();
    const configDir = path.join(root, "claude-config");
    const cwd = path.join(root, "repo");
    mkdirSync(cwd, { recursive: true });

    expect(
      await readLatestClaudeCompactionSummary({ cwd, sessionId: "missing", configDir }),
    ).toBeNull();

    const sessionId = "sess-long";
    const transcriptFile = path.join(
      claudeProjectDirSync(cwd, { configDir }),
      `${sessionId}.jsonl`,
    );
    mkdirSync(path.dirname(transcriptFile), { recursive: true });
    writeFileSync(
      transcriptFile,
      `${JSON.stringify({
        type: "user",
        isCompactSummary: true,
        message: { role: "user", content: [{ type: "text", text: "A".repeat(200) }] },
      })}\n`,
      "utf8",
    );

    const capped = await readLatestClaudeCompactionSummary({
      cwd,
      sessionId,
      configDir,
      maxChars: 80,
    });
    expect(capped).not.toBeNull();
    expect(capped!.length).toBeLessThanOrEqual(80);
    expect(capped).toContain("[Compacted summary truncated]");
  });

  test("includes compactionSummary in both provider-switch handoff and cross-provider fork attachments", () => {
    const rows = [
      {
        epoch: "epoch-1",
        seq: 1,
        timestamp: 1000,
        item: { type: "user_message" as const, id: "u1", text: "Continue the migration" },
      },
      {
        epoch: "epoch-1",
        seq: 2,
        timestamp: 2000,
        item: { type: "assistant_message" as const, id: "a1", text: "Working on step 3 now." },
      },
    ];

    const switchHandoff = buildProviderSwitchHandoff({
      rows: rows.map((row) => ({ ...row, seqStart: row.seq, seqEnd: row.seq })),
      hasOlder: true,
      fromProvider: "claude",
      toProvider: "antigravity",
      agentTitle: "Migration",
      cwd: "/repo",
      compactionSummary: "Steps 1 and 2 are complete; DB schema is v4.",
    });
    expect(switchHandoff.attachment?.text).toContain("[Compacted summary of earlier conversation]");
    expect(switchHandoff.attachment?.text).toContain(
      "Steps 1 and 2 are complete; DB schema is v4.",
    );
    expect(switchHandoff.attachment?.text).toContain("[Recent conversation]");
    expect(switchHandoff.attachment?.text).toContain("Continue the migration");

    const forkHandoff = buildAgentForkContextAttachment({
      rows,
      agentTitle: "Migration",
      cwd: "/repo",
      compactionSummary: "Steps 1 and 2 are complete; DB schema is v4.",
    });
    expect(forkHandoff.attachment.text).toContain("[Compacted summary of earlier conversation]");
    expect(forkHandoff.attachment.text).toContain("Steps 1 and 2 are complete; DB schema is v4.");
    expect(forkHandoff.attachment.text).toContain("[Recent conversation]");
    expect(forkHandoff.attachment.text).toContain("Working on step 3 now.");
  });
});
