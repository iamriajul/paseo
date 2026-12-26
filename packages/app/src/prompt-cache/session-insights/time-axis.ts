import type { SessionInsights, SessionInsightsSlot } from "@getpaseo/protocol/session-insights";

/** One bar of the chart: a slot of the axis, whether or not anything happened in it. */
export interface AxisBar {
  startMs: number;
  endMs: number;
  /** What happened here; empty for a quiet slot. */
  slot: SessionInsightsSlot;
  /**
   * Highest context in the slot. A slot without a request keeps the size the last one left,
   * because the context stays that large while the agent waits. Undefined before the first.
   */
  contextTokens: number | undefined;
  /** Context after the slot less the context before it; undefined when either is unknown. */
  contextChange: number | undefined;
}

export type AxisLane = "actions" | "cost";

export function actionCount(slot: SessionInsightsSlot): number {
  return (slot.commands ?? 0) + (slot.edits ?? 0) + (slot.reads ?? 0) + (slot.other ?? 0);
}

/** The host leaves quiet slots out; the axis needs them, or time would not run evenly. */
export function buildAxis(
  insights: Pick<SessionInsights, "slots" | "slotMs" | "range" | "openingContextTokens">,
): AxisBar[] {
  const { slots, slotMs, range } = insights;
  const byStart = new Map(slots.map((slot) => [slot.startMs, slot]));
  const anchorMs = slots[0]?.startMs ?? range.startMs;
  const firstMs = anchorMs - Math.ceil((anchorMs - range.startMs) / slotMs) * slotMs;
  const bars: AxisBar[] = [];
  let context = insights.openingContextTokens;
  for (let startMs = firstMs; startMs < range.endMs || byStart.has(startMs); startMs += slotMs) {
    const slot = byStart.get(startMs) ?? { startMs };
    const after = slot.contextTokens ?? context;
    bars.push({
      startMs,
      endMs: startMs + slotMs,
      slot,
      contextTokens: slot.peakContextTokens ?? after,
      contextChange:
        slot.contextTokens !== undefined && context !== undefined
          ? slot.contextTokens - context
          : undefined,
    });
    context = after;
  }
  return bars;
}

export type RangePreset = "all" | "7d" | "24h" | "1h";

const HOUR_MS = 60 * 60_000;
export const PRESET_MS: Record<Exclude<RangePreset, "all">, number> = {
  "7d": 7 * 24 * HOUR_MS,
  "24h": 24 * HOUR_MS,
  "1h": HOUR_MS,
};

/** Presets shorter than the session; one that shows all of it would repeat "all". */
export function presetsFor(session: SessionInsights["session"]): RangePreset[] {
  const span = session.endMs - session.startMs;
  const shorter = (["7d", "24h", "1h"] as const).filter((preset) => PRESET_MS[preset] < span);
  return ["all", ...shorter];
}
