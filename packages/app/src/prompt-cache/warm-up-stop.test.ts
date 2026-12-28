import { describe, expect, it } from "vitest";
import type { CacheWarmStop } from "@getpaseo/protocol/agent-cache-warm";
import { describeAccountPause, describeWakeUpHold, describeWarmUpStop } from "./warm-up-stop";

describe("describeWakeUpHold", () => {
  const now = new Date("2026-11-07T15:00:00Z").getTime();

  it("names the held wake-up, the account and when it is back", () => {
    expect(
      describeWakeUpHold(
        {
          kind: "heartbeat",
          reason: "cooldown",
          account: "s***b",
          until: "2026-11-07T15:20:00Z",
          heldAt: "2026-11-07T14:58:00Z",
          count: 1,
        },
        now,
      ),
    ).toMatch(
      /^Heartbeat held · s\*\*\*b is cooling down \(back \S.*\) · goes out when it's back$/,
    );
  });

  it("counts coalesced repeats and other held wake-ups together", () => {
    expect(
      describeWakeUpHold(
        {
          kind: "agent-message",
          reason: "quota",
          account: "s***b",
          window: "5h",
          until: "2026-11-07T15:10:00Z",
          heldAt: "2026-11-07T14:58:00Z",
          count: 3,
        },
        now,
      ),
    ).toMatch(
      /^3 wake-ups held · s\*\*\*b used up its 5h quota \(back \S.*\) · they go out when it's back$/,
    );
  });
});

describe("describeAccountPause", () => {
  const now = new Date("2026-11-07T15:00:00Z").getTime();

  it("names the account, its cooldown and when it ends", () => {
    const text = describeAccountPause(
      { reason: "cooldown", account: "u***a", until: "2026-11-07T15:43:00Z" },
      now,
    );
    expect(text).toMatch(
      /^Paused · u\*\*\*a is cooling down \(back \S.*\) · resumes on your next message$/,
    );
  });

  it("names the used-up window", () => {
    expect(
      describeAccountPause(
        { reason: "quota", account: "s***b", window: "5h", until: "2026-11-07T17:00:00Z" },
        now,
      ),
    ).toMatch(/^Paused · s\*\*\*b used up its 5h quota \(back \S/);
  });

  it("leaves the time out when the Gateway does not say", () => {
    expect(describeAccountPause({ reason: "cooldown", account: "u***a" }, now)).toBe(
      "Paused · u***a is cooling down · resumes on your next message",
    );
  });

  it("names the account the Gateway moved the session to", () => {
    expect(describeAccountPause({ reason: "moved", account: "n***u" }, now)).toBe(
      "Paused · the gateway had already moved this session to n***u · resumes on your next message",
    );
  });

  it("says the gateway did not answer, and that it checks again while it still can", () => {
    expect(
      describeAccountPause(
        { reason: "unconfirmed", account: "", retryAt: "2026-11-07T15:00:20Z" },
        now,
      ),
    ).toBe(
      "Paused · couldn't confirm the account could serve (gateway didn't answer) · checking again shortly",
    );
  });

  it.each([
    ["unlisted", "u***a no longer serves this model"],
    ["untracked", "the gateway no longer tracks this session"],
    ["unsupported", "the gateway can't say which account serves this session"],
  ])("explains %s", (reason, clause) => {
    expect(
      describeAccountPause({ reason, account: reason === "unlisted" ? "u***a" : "" }, now),
    ).toBe(`Paused · ${clause} · resumes on your next message`);
  });
});

describe("describeWarmUpStop", () => {
  it("reads the account's return at the time the warm-up stopped", () => {
    const stop: CacheWarmStop = {
      at: "2026-11-07T13:00:00Z",
      reason: "quota",
      account: "s***b",
      window: "5h",
      until: "2026-11-07T14:05:00Z",
    };
    expect(describeWarmUpStop(stop)).toMatch(
      /^Warm-up skipped: s\*\*\*b used up its 5h quota \(back \S.*\), cache left to expire$/,
    );
  });

  it("names the warm-up's own limits as a stop", () => {
    expect(describeWarmUpStop({ at: "2026-11-07T13:00:00Z", reason: "capped" })).toBe(
      "Warm-up stopped: the idle cap was reached, cache left to expire",
    );
    expect(describeWarmUpStop({ at: "2026-11-07T13:00:00Z", reason: "off" })).toBe(
      "Warm-up stopped: warm-up was off, cache left to expire",
    );
    expect(describeWarmUpStop({ at: "2026-12-28T09:20:25Z", reason: "restart" })).toBe(
      "Warm-up stopped: the host restarted or was off, cache left to expire",
    );
  });
});
