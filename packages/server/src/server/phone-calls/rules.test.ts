import { describe, expect, test } from "vitest";
import { findRefusal, isQuiet, readClock, type PhoneCallSettings } from "./rules.js";

const settings: PhoneCallSettings = {
  enabled: true,
  ownerNumber: "+15550111",
  allowedAgentIds: ["agent"],
  quietHours: { enabled: true, start: "22:00", end: "08:00" },
  timeZone: "Asia/Dhaka",
  dailyLimit: 2,
  ringSeconds: 45,
};

describe("quiet hours", () => {
  test.each([
    ["22:00", true],
    ["23:59", true],
    ["00:00", true],
    ["07:59", true],
    ["08:00", false],
    ["21:59", false],
  ])("over midnight, %s is quiet: %s", (time, expected) => {
    expect(isQuiet(settings.quietHours, time)).toBe(expected);
  });

  test("within one day, and switched off", () => {
    const lunch = { enabled: true, start: "12:00", end: "13:00" };
    expect(isQuiet(lunch, "12:30")).toBe(true);
    expect(isQuiet(lunch, "13:00")).toBe(false);
    expect(isQuiet({ ...lunch, enabled: false }, "12:30")).toBe(false);
  });

  test("count in the user's time zone", () => {
    // 20:00 UTC is 02:00 the next day in Dhaka.
    const now = new Date("2027-03-01T20:00:00Z");
    expect(readClock(now, "Asia/Dhaka")).toEqual({ day: "2027-03-02", time: "02:00" });
    const call = { agentId: "agent", callsToday: 0, now };
    expect(findRefusal(settings, call)).toContain("It is 02:00 for the user");
    expect(findRefusal({ ...settings, timeZone: "UTC" }, call)).toBeNull();
  });
});

test("the daily limit refuses the call after the last one it allows", () => {
  const now = new Date("2027-03-01T06:00:00Z");
  expect(findRefusal(settings, { agentId: "agent", callsToday: 1, now })).toBeNull();
  expect(findRefusal(settings, { agentId: "agent", callsToday: 2, now })).toContain(
    "limit of 2 calls a day",
  );
});
