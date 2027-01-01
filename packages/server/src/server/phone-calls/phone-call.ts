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

function fromConversation(end: ConversationEnd): PhoneCallResult {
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
  }
}

function toResult(
  wasAnswered: boolean,
  end: ConversationEnd | null,
  { reason, detail }: PhoneHangup,
): PhoneCallResult {
  if (wasAnswered) {
    if (end) return fromConversation(end);
    return {
      outcome: "ended_early",
      detail: reason === "failed" ? `The line was lost: ${detail}` : "The user hung up",
    };
  }
  if (end?.kind === "voice_lost") {
    return { outcome: "failed", detail: `The voice could not be reached: ${end.detail}` };
  }
  return { outcome: UNANSWERED[reason], detail };
}

/** Rings, talks, and hangs up. */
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

  async function run(): Promise<PhoneCallResult> {
    if (!hangUp.signal.aborted) await once(hangUp.signal, "abort");
    await conversation
      .close()
      .catch((error: unknown) => logger.warn({ err: error }, "Closing the voice failed"));
    return toResult(wasAnswered, end ?? conversation.getFarewell(), hangup);
  }

  line = channel.dial(
    { callId, to: options.to, ringTimeoutMs: options.ringTimeoutMs },
    {
      ringing() {
        conversation.open();
        options.onRinging();
      },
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
  return {
    result: run(),
    stop() {
      line?.hangUp({ afterQueued: false });
      hangUp.abort();
    },
  };
}
