import type { TFunction } from "i18next";
import {
  PHONE_CALL_OUTCOMES,
  PHONE_CALL_RING_SECONDS,
  PHONE_NUMBER_PATTERN,
  type PhoneCallRecord,
  type PhoneCallsStatus,
} from "@getpaseo/protocol/messages";
import { formatTimeAgo } from "@/utils/time";

/** Turns what people type or paste, such as `00880 1711-111111`, into `+8801711111111`. */
export function parsePhoneNumber(text: string): string | null {
  const number = text.replace(/[\s().-]/g, "").replace(/^00/, "+");
  return PHONE_NUMBER_PATTERN.test(number) ? number : null;
}

/** Every half hour, plus the saved time when it is another one. */
export function clockTimeOptions(saved: string): { value: string; label: string }[] {
  const times = new Set([saved]);
  for (let hour = 0; hour < 24; hour += 1) {
    const padded = String(hour).padStart(2, "0");
    times.add(`${padded}:00`).add(`${padded}:30`);
  }
  return [...times].sort().map((time) => ({ value: time, label: time }));
}

export function numberOptions(
  choices: readonly number[],
  saved: number,
  label: (value: number) => string,
): { value: string; label: string }[] {
  return [...new Set([...choices, saved])]
    .sort((left, right) => left - right)
    .map((value) => ({ value: String(value), label: label(value) }));
}

export const DAILY_LIMIT_CHOICES = [1, 2, 3, 5, 10, 20];
export const RING_CHOICES = PHONE_CALL_RING_SECONDS;

/** What is still missing before a call can ring, most basic first. */
export function findMissingSetup(status: PhoneCallsStatus): "voice" | "link" | "number" | null {
  if (!status.voiceReady) return "voice";
  if (status.link.state !== "connected") return "link";
  return status.ownerNumber ? null : "number";
}

const KNOWN_OUTCOMES: ReadonlySet<string> = new Set(PHONE_CALL_OUTCOMES);

export function describeCall(call: PhoneCallRecord, t: TFunction): string {
  const time = formatTimeAgo(new Date(call.requestedAt));
  if (call.state !== "ended") return `${t("phoneCalls.recent.running")} · ${time}`;
  // A newer host may know an outcome this app does not.
  const outcome =
    call.outcome && KNOWN_OUTCOMES.has(call.outcome)
      ? t(`phoneCalls.outcomes.${call.outcome}`)
      : t("phoneCalls.outcomes.unknown");
  return `${outcome} · ${time}`;
}
