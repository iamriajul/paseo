import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sanitizeUiStateKey } from "./keys.js";
import { UiStateStore } from "./store.js";

describe("sanitizeUiStateKey", () => {
  it("rejects empty keys", () => {
    expect(() => sanitizeUiStateKey("")).toThrow(/empty/);
    expect(() => sanitizeUiStateKey("   ")).toThrow(/empty/);
  });

  it("replaces path separators", () => {
    expect(sanitizeUiStateKey("a/b\\c")).toBe("a_b_c");
  });

  it("replaces Windows-reserved filename characters", () => {
    expect(sanitizeUiStateKey("agent:agt_1")).toBe("agent_agt_1");
    expect(sanitizeUiStateKey("review:workspace=ws1:mode=working")).toBe(
      "review_workspace=ws1_mode=working",
    );
    expect(sanitizeUiStateKey('a*b?c"d<e>f|g')).toBe("a_b_c_d_e_f_g");
  });
});

describe("UiStateStore", () => {
  let home: string;
  let store: UiStateStore;
  let now: number;

  beforeEach(async () => {
    home = await createTempDir("paseo-ui-state-", { cleanup: "manual" });
    now = Date.parse("2026-08-01T00:00:00.000Z");
    store = new UiStateStore(home, () => now);
  });

  afterEach(async () => {
    await removeTempDir(home);
  });

  it("upserts and gets composer text", async () => {
    await store.upsert({
      namespace: "composer",
      key: "agent:agt_1",
      record: { text: "hello", updatedAt: "2026-08-01T00:00:00.000Z" },
    });
    const got = await store.get({ namespace: "composer", key: "agent:agt_1" });
    expect(got).toMatchObject({ text: "hello" });
  });

  it("returns null for missing keys", async () => {
    expect(await store.get({ namespace: "composer", key: "agent:missing" })).toBeNull();
  });

  const composer = { namespace: "composer" as const, key: "agent:agt_1" };
  const draft = (text: string, updatedAt = "2000-01-01T00:00:00.000Z") => ({ text, updatedAt });
  const readText = async () => (await store.get(composer))?.text;

  it("orders edits by their age, whatever the senders' clocks say", async () => {
    await store.upsert({
      ...composer,
      record: draft("typed just now", "2001-01-01T00:00:00.000Z"),
      ageMs: 0,
    });
    const older = await store.upsert({
      ...composer,
      record: draft("typed an hour ago", "2099-01-01T00:00:00.000Z"),
      ageMs: 3_600_000,
    });
    expect(older.applied).toBe(false);
    expect(older.entry?.record?.text).toBe("typed just now");
    expect(await readText()).toBe("typed just now");
  });

  it("takes an edit without an age as made now", async () => {
    await store.upsert({ ...composer, record: draft("old", "2099-01-01T00:00:00.000Z") });
    now += 1;
    const result = await store.upsert({ ...composer, record: draft("new") });
    expect(result.applied).toBe(true);
    expect(await readText()).toBe("new");
  });

  it("applies an edit made on the version it holds, even if delay makes it look older", async () => {
    const first = await store.upsert({ ...composer, record: draft("one"), ageMs: 0 });
    const second = await store.upsert({
      ...composer,
      record: draft("one two"),
      ageMs: 400,
      baseUpdatedAt: first.entry?.updatedAt,
    });
    expect(second.applied).toBe(true);
    expect(await readText()).toBe("one two");
    expect(second.entry?.updatedAt).not.toBe(first.entry?.updatedAt);
  });

  it("accepts an edit over a record an earlier version stamped in the future", async () => {
    await mkdir(join(home, "ui-state", "composer"), { recursive: true });
    await writeFile(
      join(home, "ui-state", "composer", "agent_agt_1.json"),
      JSON.stringify({ key: composer.key, record: draft("stuck", "2099-01-01T00:00:00.000Z") }),
    );
    const result = await store.upsert({ ...composer, record: draft("moving on"), ageMs: 0 });
    expect(result.applied).toBe(true);
    expect(await readText()).toBe("moving on");
  });

  it("remembers a clear, so an older offline edit cannot bring the draft back", async () => {
    await store.upsert({ ...composer, record: draft("sent"), ageMs: 0 });
    now += 1000;
    expect((await store.clear({ ...composer, ageMs: 0 })).applied).toBe(true);
    expect(await store.get(composer)).toBeNull();
    expect(await store.getEntry(composer)).toMatchObject({ record: null });
    expect(await store.list({ namespace: "composer" })).toEqual([]);

    const late = await store.upsert({ ...composer, record: draft("sent"), ageMs: 500 });
    expect(late.applied).toBe(false);
    now += 1000;
    const fresh = await store.upsert({ ...composer, record: draft("next"), ageMs: 0 });
    expect(fresh.applied).toBe(true);
  });

  it("does not clear text newer than the clear", async () => {
    await store.upsert({ ...composer, record: draft("keep"), ageMs: 0 });
    expect((await store.clear({ ...composer, ageMs: 5000 })).applied).toBe(false);
    expect(await readText()).toBe("keep");
  });

  it("forgets clears after a month", async () => {
    await store.upsert({ ...composer, record: draft("a"), ageMs: 0 });
    await store.clear(composer);
    now += 31 * 24 * 60 * 60 * 1000;
    const restarted = new UiStateStore(home, () => now);
    const other = { namespace: "composer" as const, key: "agent:agt_2" };
    await restarted.upsert({ ...other, record: draft("b") });
    await restarted.clear(other);
    expect(await restarted.getEntry(composer)).toBeNull();
    expect(await restarted.getEntry(other)).not.toBeNull();
  });

  it("lists entries filtered by keyPrefix", async () => {
    await store.upsert({
      namespace: "composer",
      key: "agent:a",
      record: { text: "a", updatedAt: "2026-08-01T00:00:00.000Z" },
    });
    await store.upsert({
      namespace: "composer",
      key: "agent:b",
      record: { text: "b", updatedAt: "2026-08-01T00:00:00.000Z" },
    });
    await store.upsert({
      namespace: "composer",
      key: "draft:x",
      record: { text: "x", updatedAt: "2026-08-01T00:00:00.000Z" },
    });
    const agents = await store.list({ namespace: "composer", keyPrefix: "agent:" });
    expect(agents.map((entry) => entry.key)).toEqual(["agent:a", "agent:b"]);
  });

  it("stores review comments", async () => {
    const key = "review:workspace=ws1:mode=working:base=main:ignoreWhitespace=false";
    await store.upsert({
      namespace: "review",
      key,
      record: {
        comments: [
          {
            id: "c1",
            filePath: "src/a.ts",
            side: "new",
            lineNumber: 3,
            body: "fix me",
            createdAt: "2026-08-01T00:00:00.000Z",
            updatedAt: "2026-08-01T00:00:00.000Z",
          },
        ],
        updatedAt: "2026-08-01T00:00:00.000Z",
      },
    });
    const got = await store.get({ namespace: "review", key });
    expect(got?.comments?.[0]?.body).toBe("fix me");
  });
});
