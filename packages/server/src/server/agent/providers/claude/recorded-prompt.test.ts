import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { createTempDir } from "../../../../test-utils/temp-dir.js";
import { hasDroppedRecordedPrompt } from "./recorded-prompt.js";

const record = { type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: ["x"] } };
const compaction = {
  type: "system",
  subtype: "compact_boundary",
  content: "Conversation compacted",
};
const message = { type: "user", message: { role: "user", content: "hello" } };
/** Longer than one read, so entries on both sides of it sit in different chunks. */
const longMessage = { type: "user", message: { role: "user", content: "é".repeat(1_500_000) } };

async function dropped(entries: unknown[]): Promise<boolean> {
  const file = path.join(await createTempDir("recorded-prompt-"), "transcript.jsonl");
  await writeFile(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
  return hasDroppedRecordedPrompt(file);
}

describe("hasDroppedRecordedPrompt", () => {
  test.each([
    { name: "a compaction after the record", entries: [record, compaction, message], is: true },
    { name: "a new record since", entries: [record, compaction, message, record], is: false },
    { name: "no compaction", entries: [record, message], is: false },
    { name: "an empty transcript", entries: [], is: false },
    {
      name: "long messages between",
      entries: [record, longMessage, compaction, longMessage],
      is: true,
    },
    {
      name: "a long message after a record",
      entries: [compaction, record, longMessage],
      is: false,
    },
    {
      name: "a tool result that quotes a compaction",
      entries: [record, { type: "user", toolUseResult: compaction }],
      is: false,
    },
    {
      name: "a subagent's compaction",
      entries: [record, { ...compaction, isSidechain: true }],
      is: false,
    },
  ])("$name: $is", async ({ entries, is }) => {
    await expect(dropped(entries)).resolves.toBe(is);
  });
});
