import { formatTokenCount } from "@/components/context-window-meter.utils";
import { formatPreciseDuration } from "@/usage/format";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

function isSameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString([], { month: "short", day: "numeric" });
}

export function formatClock(ms: number, seconds = false): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  });
}

export function formatMoment(ms: number): string {
  return `${formatDay(ms)}, ${formatClock(ms)}`;
}

/** "Nov 6, 09:00 – 09:15"; a whole-day slot is its dates alone. */
export function formatSpan(fromMs: number, toMs: number): string {
  const length = toMs - fromMs;
  if (length >= DAY_MS && formatClock(fromMs) === formatClock(toMs)) {
    const lastDay = formatDay(toMs - 1);
    const from = formatDay(fromMs);
    return from === lastDay ? from : `${from} – ${lastDay}`;
  }
  const seconds = length < MINUTE_MS;
  const from = `${formatDay(fromMs)}, ${formatClock(fromMs, seconds)}`;
  const to = `${isSameDay(fromMs, toMs) ? "" : `${formatDay(toMs)}, `}${formatClock(toMs, seconds)}`;
  return `${from} – ${to}`;
}

/** Times under the axis: clock times within a day or two, days beyond that. */
export function formatAxisTime(ms: number, range: { startMs: number; endMs: number }): string {
  const span = range.endMs - range.startMs;
  if (span > 4 * DAY_MS) return formatDay(ms);
  return isSameDay(range.startMs, range.endMs) ? formatClock(ms) : formatMoment(ms);
}

export function formatPercent(fraction: number): string {
  return fraction > 0 && fraction < 0.01 ? "<1%" : `${Math.floor(fraction * 100)}%`;
}

/** "840k", "1.9M": sums pass a million, where a rounded "2m" would also read as two minutes. */
export function formatTokens(tokens: number): string {
  if (tokens < 1_000_000) return formatTokenCount(tokens);
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/** A length to read at a glance, so no seconds once it passes a minute. */
export function formatLength(ms: number): string {
  return formatPreciseDuration(ms < MINUTE_MS ? ms : Math.round(ms / MINUTE_MS) * MINUTE_MS);
}
