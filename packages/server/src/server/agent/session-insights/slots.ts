const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Slot lengths a person can name: "each bar is 15 minutes". */
const SLOT_LENGTHS = [
  SECOND,
  5 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  7 * DAY,
  14 * DAY,
  28 * DAY,
] as const;

export interface TimeGrid {
  slotMs: number;
  /** Start of the slot `ms` falls in. */
  slotStart(ms: number): number;
}

/** The shortest nameable slots that fit the range into `maxSlots`, aligned to the viewer's clock. */
export function gridFor(input: {
  startMs: number;
  endMs: number;
  maxSlots: number;
  utcOffsetMinutes: number;
}): TimeGrid {
  const span = Math.max(1, input.endMs - input.startMs);
  const slotMs =
    // One slot of the budget goes to the partial slot alignment adds.
    SLOT_LENGTHS.find((length) => span / length <= input.maxSlots - 1) ??
    Math.ceil(span / (input.maxSlots - 1) / DAY) * DAY;
  const offsetMs = input.utcOffsetMinutes * MINUTE;
  return {
    slotMs,
    slotStart: (ms) => Math.floor((ms + offsetMs) / slotMs) * slotMs - offsetMs,
  };
}
