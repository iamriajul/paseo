import type { CacheWarmStop } from "@getpaseo/protocol/agent-cache-warm";
import type { AgentCacheWarmPause, AgentWakeUpHold } from "@getpaseo/protocol/messages";
import { formatResetTime } from "@/usage/format";

/** What a warm-up stop or an account pause says about the account; both share the vocabulary. */
type WarmUpReasonFacts = Pick<CacheWarmStop, "reason" | "account" | "until" | "window">;

/** Reasons that come from the account check; the rest are the warm-up's own limits. */
const ACCOUNT_REASONS = new Set([
  "quota",
  "cooldown",
  "unlisted",
  "moved",
  "untracked",
  "unsupported",
  "unconfirmed",
]);

/** The warm-up's own limits, whose wording needs no account. */
const OWN_REASONS: Record<string, string | undefined> = {
  capped: "the idle cap was reached",
  failed: "the last warm-up didn't reach Anthropic",
  "parent-answers": "a question waits on the parent agent",
  off: "warm-up was off",
  busy: "the agent was busy, and a ping needs it idle",
  closed: "the agent was closed",
  compacted: "it pauses after a compaction",
  "miss-limit": "the cache miss limit had stopped the agent",
  restart: "the host restarted or was off",
  late: "the host didn't start it in time",
};

/**
 * Why the warm-up could not go out, as a clause: "s***b used up its 5h quota (back 14:05)".
 * `until` is judged at `now`: the pill passes the clock, insights pass the stop's own time.
 */
export function describeWarmUpReason(facts: WarmUpReasonFacts, now: number): string {
  const account = facts.account || "the account";
  const until = formatResetTime(facts.until, now);
  const back = until ? ` (back ${until})` : "";
  switch (facts.reason) {
    case "quota":
      return `${account} used up its ${facts.window ? `${facts.window} ` : ""}quota${back}`;
    case "cooldown":
      return `${account} is cooling down${back}`;
    case "unlisted":
      return `${account} no longer serves this model`;
    case "moved":
      return facts.account
        ? `the gateway had already moved this session to ${facts.account}`
        : "the gateway had already moved this session to another account";
    case "untracked":
      return "the gateway no longer tracks this session";
    case "unsupported":
      return "the gateway can't say which account serves this session";
    case "unconfirmed":
      return "couldn't confirm the account could serve (gateway didn't answer)";
    default:
      return OWN_REASONS[facts.reason] ?? "the serving account couldn't take it";
  }
}

/** "Warm-up skipped: s***b used up its 5h quota (back 14:05), cache left to expire". */
export function describeWarmUpStop(stop: CacheWarmStop): string {
  const verb = ACCOUNT_REASONS.has(stop.reason) || stop.reason === "failed" ? "skipped" : "stopped";
  const reason = describeWarmUpReason(stop, Date.parse(stop.at));
  return `Warm-up ${verb}: ${reason}, cache left to expire`;
}

/**
 * "Paused · s***b is cooling down (back 17:43) · resumes on your next message". An unanswered
 * check that still has time reads the gateway again instead of waiting for a message.
 */
export function describeAccountPause(pause: AgentCacheWarmPause, now = Date.now()): string {
  const next = pause.retryAt ? "checking again shortly" : "resumes on your next message";
  return `Paused · ${describeWarmUpReason(pause, now)} · ${next}`;
}

const WAKE_UP_KINDS: Record<string, string> = {
  heartbeat: "Heartbeat",
  "agent-message": "Agent message",
  "agent-notification": "Agent notification",
  restart: "Restart resume",
};

/**
 * "Heartbeat held · s***b is cooling down (back 14:20) · goes out when it's back". Automated
 * wake-ups wait for the serving account so the next request reads its cache there.
 */
export function describeWakeUpHold(hold: AgentWakeUpHold, now = Date.now()): string {
  const what =
    hold.count > 1
      ? `${hold.count} wake-ups held`
      : `${WAKE_UP_KINDS[hold.kind] ?? "Wake-up"} held`;
  const goes = hold.count > 1 ? "they go out when it's back" : "goes out when it's back";
  return `${what} · ${describeWarmUpReason(hold, now)} · ${goes}`;
}
