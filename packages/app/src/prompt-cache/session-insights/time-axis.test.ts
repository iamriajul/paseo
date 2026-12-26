import { describe, expect, it } from "vitest";
import { buildAxis, presetsFor } from "./time-axis";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("buildAxis", () => {
  it("gives quiet slots a bar that keeps the context the last request left", () => {
    const bars = buildAxis({
      range: { startMs: 2 * MINUTE + 10, endMs: 6 * MINUTE + 10 },
      slotMs: MINUTE,
      openingContextTokens: 40_000,
      slots: [
        { startMs: 3 * MINUTE, contextTokens: 60_000, peakContextTokens: 90_000 },
        { startMs: 6 * MINUTE, contextTokens: 65_000, peakContextTokens: 65_000 },
      ],
    });
    expect(bars.map((bar) => bar.startMs / MINUTE)).toEqual([2, 3, 4, 5, 6]);
    expect(bars.map((bar) => bar.contextTokens)).toEqual([40_000, 90_000, 60_000, 60_000, 65_000]);
    expect(bars.map((bar) => bar.contextChange)).toEqual([
      undefined,
      20_000,
      undefined,
      undefined,
      5_000,
    ]);
  });

  it("does not invent a context before the first recorded request", () => {
    const bars = buildAxis({
      range: { startMs: 0, endMs: 2 * MINUTE },
      slotMs: MINUTE,
      slots: [
        { startMs: 0, commands: 2 },
        { startMs: MINUTE, contextTokens: 5, peakContextTokens: 5 },
      ],
    });
    expect(bars.map((bar) => bar.contextTokens)).toEqual([undefined, 5]);
  });
});

describe("presetsFor", () => {
  it("offers only the ranges shorter than the session", () => {
    expect(presetsFor({ startMs: 0, endMs: 30 * MINUTE })).toEqual(["all"]);
    expect(presetsFor({ startMs: 0, endMs: 30 * HOUR })).toEqual(["all", "24h", "1h"]);
  });
});
