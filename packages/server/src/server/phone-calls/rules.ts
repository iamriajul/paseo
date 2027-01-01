import type { PhoneCallQuietHours } from "@getpaseo/protocol/messages";

export interface PhoneCallSettings {
  enabled: boolean;
  /** The user's own number, the only one Paseo calls. */
  ownerNumber: string | null;
  allowedAgentIds: string[];
  quietHours: PhoneCallQuietHours;
  /** Null until an app told Paseo where the user is: then this computer's zone counts. */
  timeZone: string | null;
  dailyLimit: number;
  ringSeconds: number;
}

/** Minutes past midnight at `HH:MM`. */
function toMinutes(time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

export function resolveTimeZone(settings: Pick<PhoneCallSettings, "timeZone">): string {
  return settings.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function isTimeZone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat("en-GB", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function readClock(now: Date, timeZone: string): { day: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

export function isQuiet(quietHours: PhoneCallQuietHours, time: string): boolean {
  if (!quietHours.enabled) return false;
  const [start, end, at] = [quietHours.start, quietHours.end, time].map(toMinutes);
  return start <= end ? at >= start && at < end : at >= start || at < end;
}

/** Why an agent may not call the user now, or null when it may. Written for the agent. */
export function findRefusal(
  settings: PhoneCallSettings,
  call: { agentId: string; callsToday: number; now: Date },
): string | null {
  const instead = "Ask in your reply instead.";
  if (!settings.enabled) {
    return `The user has not turned phone calls on. ${instead}`;
  }
  if (!settings.allowedAgentIds.includes(call.agentId)) {
    return `The user has not allowed you to call them. ${instead} They choose who may call in this host's settings, under Calls.`;
  }
  const timeZone = resolveTimeZone(settings);
  const { time } = readClock(call.now, timeZone);
  if (isQuiet(settings.quietHours, time)) {
    const { start, end } = settings.quietHours;
    return `It is ${time} for the user, and they take no calls from ${start} to ${end} (${timeZone}). ${instead}`;
  }
  if (call.callsToday >= settings.dailyLimit) {
    return `The user's limit of ${settings.dailyLimit} calls a day is used up. ${instead}`;
  }
  return null;
}
