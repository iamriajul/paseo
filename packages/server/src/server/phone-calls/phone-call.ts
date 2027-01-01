import { once } from "node:events";
import type pino from "pino";
import type { PhoneCallOutcome } from "@getpaseo/protocol/messages";
import type { ResolvedGatewayConfig } from "../agent/gateway/config.js";
import type { OpenLiveCall, SpokenTurn } from "../voice-live/live-call.js";
import type { PhoneChannel, PhoneHangup, PhoneLine } from "./channel.js";
import {
  PhoneConversation,
  type ConversationEnd,
  type PhoneConversationTimings,
} from "./conversation.js";
import { buildPhoneInstructions, type PhoneCallBrief } from "./prompts.js";
import { readClock } from "./rules.js";

export interface PhoneCallResult {
  outcome: PhoneCallOutcome;
  detail?: string;
  summary?: string;
}

export interface StartPhoneCallOptions {
  callId: string;
  brief: PhoneCallBrief;
  agentTitle: string | null;
  to: string;
  ringTimeoutMs: number;
  channel: PhoneChannel;
  gateway: ResolvedGatewayConfig;
  /** The user's, for the times in the outcome. */
  timeZone: string;
  /** When a used-up voice comes back, for a refusal that did not say. */
  findVoiceReset(): Promise<Date | null>;
  models: readonly OpenLiveCall[];
  timings: PhoneConversationTimings;
  logger: pino.Logger;
  onRinging(): void;
  onAnswered(): void;
  onSaid(turn: SpokenTurn): void;
  onOpenQuestion(text: string): void;
}

export interface RunningPhoneCall {
  result: Promise<PhoneCallResult>;
  /** Hangs up at once. `result` still resolves. */
  stop(): void;
}

const UNANSWERED: Record<PhoneHangup["reason"], PhoneCallOutcome> = {
  declined: "declined",
  hangup_remote: "declined",
  busy: "busy",
  no_answer: "no_answer",
  hangup_local: "no_answer",
  failed: "failed",
};

function describeUsedUp(resetsAt: Date | null, timeZone: string): string {
  const clock = resetsAt ? readClock(resetsAt, timeZone) : null;
  const until = clock ? ` until ${clock.day} ${clock.time} (${timeZone})` : " for now";
  return `The ChatGPT account has used up its allowance${until}. Codex agents on the same account use it too`;
}

function fromConversation(end: ConversationEnd, timeZone: string): PhoneCallResult {
  switch (end.kind) {
    case "finished":
      return { outcome: "completed", summary: end.summary };
    case "later":
      return { outcome: "call_later", summary: end.summary };
    case "nobody":
      return { outcome: "nobody_spoke" };
    case "went_quiet":
      return { outcome: "ended_early", detail: "The user stopped talking" };
    case "time_up":
      return { outcome: "ended_early", detail: "The call reached its longest length" };
    case "voice_lost":
      return { outcome: "ended_early", detail: `The voice was lost: ${end.detail}` };
    case "voice_used_up":
      return { outcome: "ended_early", detail: describeUsedUp(end.resetsAt, timeZone) };
  }
}

function toResult(
  wasAnswered: boolean,
  end: ConversationEnd | null,
  { reason, detail }: PhoneHangup,
  timeZone: string,
): PhoneCallResult {
  if (wasAnswered) {
    if (end) return fromConversation(end, timeZone);
    return {
      outcome: "ended_early",
      detail: reason === "failed" ? `The line was lost: ${detail}` : "The user hung up",
    };
  }
  if (end?.kind === "voice_lost") {
    return { outcome: "failed", detail: `The voice could not be reached: ${end.detail}` };
  }
  if (end?.kind === "voice_used_up") {
    return { outcome: "failed", detail: describeUsedUp(end.resetsAt, timeZone) };
  }
  return { outcome: UNANSWERED[reason], detail };
}

/**
 * Opens the voice, rings, talks, and hangs up. The voice comes first: opening it takes two to three
 * seconds, which the user would otherwise spend listening to nothing, and without one the phone
 * must not ring at all.
 */
export function startPhoneCall(options: StartPhoneCallOptions): RunningPhoneCall {
  const { brief, callId, channel, logger } = options;
  const hangUp = new AbortController();
  let line: PhoneLine | null = null;
  let hangup: PhoneHangup = { reason: "hangup_local" };
  let end: ConversationEnd | null = null;
  let wasAnswered = false;

  const conversation = new PhoneConversation({
    instructions: buildPhoneInstructions(brief, options.agentTitle),
    questionCount: brief.questions.length,
    gateway: options.gateway,
    models: options.models,
    timings: options.timings,
    logger,
    onAudio: (pcm) => line?.play(pcm),
    onInterrupted: () => line?.clear(),
    onSaid: options.onSaid,
    onOpenQuestion: options.onOpenQuestion,
    onEnd(reached) {
      end = reached;
      line?.hangUp({ afterQueued: wasAnswered });
    },
  });

  function dial(): PhoneLine {
    return channel.dial(
      { callId, to: options.to, ringTimeoutMs: options.ringTimeoutMs },
      {
        ringing: options.onRinging,
        answered() {
          wasAnswered = true;
          conversation.pickedUp();
          options.onAnswered();
        },
        audio: (pcm) => conversation.hear(pcm),
        ended(reached) {
          hangup = reached;
          hangUp.abort();
        },
      },
    );
  }

  async function closeVoice(): Promise<void> {
    await conversation
      .close()
      .catch((error: unknown) => logger.warn({ err: error }, "Closing the voice failed"));
  }

  async function run(): Promise<PhoneCallResult> {
    try {
      await conversation.open();
      if (!end && !hangUp.signal.aborted) {
        line = dial();
        if (!hangUp.signal.aborted) await once(hangUp.signal, "abort");
      }
    } finally {
      await closeVoice();
    }
    if (end?.kind === "voice_used_up" && !end.resetsAt) {
      end = { ...end, resetsAt: await options.findVoiceReset() };
    }
    return toResult(wasAnswered, end ?? conversation.getFarewell(), hangup, options.timeZone);
  }

  return {
    result: run(),
    stop() {
      line?.hangUp({ afterQueued: false });
      hangUp.abort();
      // Also gives up on a voice that is still being opened.
      void closeVoice();
    },
  };
}
