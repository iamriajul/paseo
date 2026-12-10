import { describe, expect, test } from "vitest";

import { convertClaudeHistoryEntry, extractUserMessageText } from "./agent.js";

describe("extractUserMessageText", () => {
  test("returns trimmed string content", () => {
    expect(extractUserMessageText("  Hello world  ")).toBe("Hello world");
  });

  test("combines multiple text blocks", () => {
    const content = [
      { type: "text", text: "First line" },
      { type: "text", text: "Second line" },
    ];

    expect(extractUserMessageText(content)).toBe("First line\n\nSecond line");
  });

  test("returns Claude slash command prompts without transcript tags", () => {
    const content =
      "<command-message>diagnose</command-message>\n<command-name>/diagnose</command-name>\n<command-args>recently the PR data does not update</command-args>";

    expect(extractUserMessageText(content)).toBe("/diagnose recently the PR data does not update");
  });

  test("returns the Claude slash command prompt when no args were recorded", () => {
    const content =
      "<command-message>caveman:caveman</command-message>\n<command-name>/caveman:caveman</command-name>";

    expect(extractUserMessageText(content)).toBe("/caveman:caveman");
  });

  test("returns null when no textual content is present", () => {
    const content = [
      { type: "image", source: "foo.png" },
      { type: "file", path: "bar.txt" },
    ];

    expect(extractUserMessageText(content)).toBeNull();
  });
});

describe("convertClaudeHistoryEntry", () => {
  test("skips SDK control-plane local command entries marked noCommandRan", async () => {
    const entry = {
      type: "user",
      uuid: "fe7e247f-9b01-4aba-b3f5-e031502a1ec4",
      noCommandRan: true,
      rowSource: "local",
      message: {
        role: "user",
        content:
          "<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>claude-opus-5-5[1m]</command-args>",
      },
    };

    const items = await convertClaudeHistoryEntry(entry, () => []);
    expect(items).toEqual([]);
  });

  test("keeps real user slash command entries without noCommandRan", async () => {
    const entry = {
      type: "user",
      uuid: "35ec9935-7b4c-44fe-a186-a6bc33432f95",
      rowSource: "local",
      message: {
        role: "user",
        content:
          "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>",
      },
    };

    const items = await convertClaudeHistoryEntry(entry, () => []);
    expect(items).toEqual([
      {
        type: "user_message",
        text: "/compact",
        messageId: "35ec9935-7b4c-44fe-a186-a6bc33432f95",
      },
    ]);
  });
});
