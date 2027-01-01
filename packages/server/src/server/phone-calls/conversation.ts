import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type pino from "pino";
import type { ResolvedGatewayConfig } from "../agent/gateway/config.js";
import { Pcm16MonoResampler } from "../agent/pcm16-resampler.js";
import {
  LIVE_SAMPLE_RATE,
  LiveVoiceLimitError,
  type HandedOverRequest,
  type LiveCall,
  type LiveCallEvents,
  type OpenLiveCall,
  type SpokenTurn,
} from "../voice-live/live-call.js";
import { isAudible } from "../voice-live/reply-audio.js";
import { CallerEar } from "./caller-ear.js";
import { PHONE_SAMPLE_RATE } from "./channel.js";
import type { CallVerdict, JudgeCall } from "./judge.js";
import { PASEO_SAYS, PHONE_HAND_OVER, type PhoneCallQuestion } from "./prompts.js";

export interface PhoneConversationTimings {
  /** How long nobody speaks before the model is asked to go on, and then before the call ends. */
  quietMs: number;
  /** How long nobody speaks before Paseo looks at whether everything is settled. */
  judgeQuietMs: number;
  /** How long after the last word a finished call is hung up. */
  goodbyeMs: number;
  maxCallMs: number;
}

export const PHONE_CONVERSATION_TIMINGS: PhoneConversationTimings = {
  quietMs: 15_000,
  judgeQuietMs: 4000,
  goodbyeMs: 2500,
  maxCallMs: 15 * 60_000,
};

const TICK_MS = 100;
const QUIET_PROMPTS = 2;
const TIME_WARNING_MS = 2 * 60_000;
/** A goodbye that was never said, or does not end, does not keep the line open. */
const MAX_GOODBYE_MS = 20_000;
const MAX_REOPENED = 2;
/** A turn whose end never arrived is over by now, so the next report of speech is a new one. */
const LOST_TURN_END_MS = 5000;
/** The user waits for the voice meanwhile. */
const JUDGE_TIMEOUT_MS = 6000;
const MAX_HELD_SPEECH_BYTES = 10 * LIVE_SAMPLE_RATE * 2;
const LIVE_BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
// GPT Live streams its silence too. Leaving long pauses out lets a queue that grew shrink again, so
// the two do not drift apart on the phone.
const KEPT_PAUSE_MS = 300;
const MAX_QUEUED_PAUSE_MS = 200;

export type ConversationEnd =
  /** `summary` is the model's own account of what was decided. */
  | { kind: "finished"; summary: string }
  | { kind: "later"; summary: string }
  | { kind: "nobody" }
  | { kind: "went_quiet" }
  | { kind: "time_up" }
  | { kind: "voice_lost"; detail: string }
  /** The ChatGPT account has no voice left until `resetsAt`, when that is known. */
  | { kind: "voice_used_up"; resetsAt: Date | null };

export interface PhoneConversationOptions {
  instructions: string;
  questions: PhoneCallQuestion[];
  judge: JudgeCall;
  gateway: ResolvedGatewayConfig;
  models: readonly OpenLiveCall[];
  timings: PhoneConversationTimings;
  logger: pino.Logger;
  /** Sound for the phone, PCM16 at `PHONE_SAMPLE_RATE`. */
  onAudio(pcm: Buffer): void;
  /** The user talks over the model: sound that is still queued must not be played. */
  onInterrupted(): void;
  onSaid(turn: SpokenTurn): void;
  /** The user asked something the brief does not answer. */
  onOpenQuestion(text: string): void;
  onEnd(end: ConversationEnd): void;
}

interface HandOver {
  /** `unmarked` has none of the words the model was asked to start with. */
  kind: "finished" | "later" | "question" | "machine" | "unmarked";
  text: string;
}

function readHandOver(words: string): HandOver {
  const match = /^\W*(finished|later|question|machine)\b[\s:.,-]*/i.exec(words);
  if (!match) return { kind: "unmarked", text: words };
  const kind = match[1].toLowerCase() as HandOver["kind"];
  return { kind, text: words.slice(match[0].length).trim() };
}

/** Copied so the samples start on an even address, which the resampler needs. */
function toSamples(pcm: Buffer): Buffer {
  return Buffer.from(Uint8Array.from(pcm.subarray(0, pcm.length & ~1)).buffer);
}

/**
 * The live voice model's side of one phone call. It decides when the conversation is over; the
 * caller hangs up.
 */
export class PhoneConversation {
  private readonly lifetime = new AbortController();
  private readonly logger: pino.Logger;
  private readonly turns: SpokenTurn[] = [];
  private call: LiveCall | null = null;
  private isOpening = false;
  private reopened = 0;
  private pickedUpAt: number | null = null;
  private farewell: { end: ConversationEnd; since: number; spoke: boolean } | null = null;
  private isOver = false;
  private closing: Promise<void> | null = null;

  private readonly ear = new CallerEar(PHONE_SAMPLE_RATE);
  private userIsSpeaking = false;
  /** When the model last reported the user's speech. */
  private userReportedAt = 0;
  private userTurns = 0;
  /** Counts the verdicts asked for; an older one that arrives late is ignored. */
  private judgements = 0;
  /** A hand-over waits for its verdict, which a quiet line must not displace. */
  private isHandOverPending = false;
  /** The user's words that were handed over and have not come as a turn. */
  private unwrittenWords: string | null = null;
  /** How much was said when the line last went quiet and was judged. */
  private judgedTurns = 0;
  private wasAskedToCheck = false;
  private quietPrompts = 0;
  private wasWarnedOfTime = false;
  /** The last time anything was heard on the line, either way. */
  private lastSoundAt = 0;
  private playsUntil = 0;
  private silentMs = 0;

  private heldSpeech: Buffer = Buffer.alloc(0);
  private toLive = new Pcm16MonoResampler({
    inputRate: PHONE_SAMPLE_RATE,
    outputRate: LIVE_SAMPLE_RATE,
  });
  private toPhone = new Pcm16MonoResampler({
    inputRate: LIVE_SAMPLE_RATE,
    outputRate: PHONE_SAMPLE_RATE,
  });
  private ticker: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: PhoneConversationOptions) {
    this.logger = options.logger;
  }

  /** Opens the model, or ends the conversation when none can be reached. */
  async open(): Promise<void> {
    if (this.call || this.isOpening || this.isOver) return;
    this.isOpening = true;
    try {
      this.onOpened(await this.connect());
    } catch (error) {
      this.end(
        error instanceof LiveVoiceLimitError
          ? { kind: "voice_used_up", resetsAt: error.resetsAt }
          : { kind: "voice_lost", detail: getErrorMessage(error) },
      );
    } finally {
      this.isOpening = false;
    }
  }

  pickedUp(): void {
    if (this.pickedUpAt !== null || this.isOver) return;
    this.pickedUpAt = Date.now();
    this.lastSoundAt = this.pickedUpAt;
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    // Without a call it is being opened again, and greets the user once it is there.
    this.call?.say(PASEO_SAYS.pickedUp);
  }

  /** The user's voice, PCM16 at `PHONE_SAMPLE_RATE`. */
  hear(pcm: Buffer): void {
    if (this.isOver || this.pickedUpAt === null) return;
    if (this.ear.isSpeech(pcm)) this.lastSoundAt = Math.max(this.lastSoundAt, Date.now());
    const speech = this.toLive.processChunk(toSamples(pcm));
    if (this.call) {
      this.call.hear(speech);
      return;
    }
    const held = Buffer.concat([this.heldSpeech, speech]);
    this.heldSpeech = held.subarray(Math.max(0, held.length - MAX_HELD_SPEECH_BYTES));
  }

  /** What was handed over when the user hung up during the goodbye. */
  getFarewell(): ConversationEnd | null {
    return this.farewell?.end ?? null;
  }

  /** The user's last words, when the call ended before the model wrote them down. */
  getUnwrittenWords(): string | null {
    return this.unwrittenWords;
  }

  /** Resolves once the model is gone, also for a second caller. */
  close(): Promise<void> {
    this.closing ??= this.shutDown();
    return this.closing;
  }

  private async shutDown(): Promise<void> {
    this.isOver = true;
    this.lifetime.abort();
    if (this.ticker) clearInterval(this.ticker);
    const { call } = this;
    this.call = null;
    await call?.close();
  }

  private async connect(): Promise<LiveCall> {
    const { signal } = this.lifetime;
    const failures: unknown[] = [];
    for (const open of this.options.models) {
      try {
        const call = await open({
          gateway: this.options.gateway,
          instructions: this.options.instructions,
          history: [...this.turns],
          handOver: PHONE_HAND_OVER,
          events: this.callEvents(),
          signal,
          logger: this.logger,
        });
        if (signal.aborted) await call.close();
        signal.throwIfAborted();
        this.logger.info({ model: call.model }, "Voice opened for a phone call");
        return call;
      } catch (error) {
        signal.throwIfAborted();
        this.logger.warn({ err: error }, "A live voice model could not be reached");
        failures.push(error);
      }
    }
    const limits = failures.filter((failure) => failure instanceof LiveVoiceLimitError);
    throw limits.find(({ resetsAt }) => resetsAt) ?? limits[0] ?? failures.at(-1);
  }

  private onOpened(call: LiveCall): void {
    this.call = call;
    if (this.pickedUpAt === null) return;
    this.lastSoundAt = Date.now();
    call.say(this.turns.length > 0 ? PASEO_SAYS.reconnected : PASEO_SAYS.pickedUp);
    if (this.heldSpeech.length > 0) call.replay(this.heldSpeech);
    this.heldSpeech = Buffer.alloc(0);
  }

  private callEvents(): LiveCallEvents {
    return {
      audio: (pcm) => this.play(pcm),
      userSpeaking: (isSpeaking) => this.onUserSpeaking(isSpeaking),
      said: (turn) => {
        if (this.pickedUpAt === null || this.isOver) return;
        this.turns.push(turn);
        if (turn.role === "user") this.unwrittenWords = null;
        this.lastSoundAt = Math.max(this.lastSoundAt, Date.now());
        if (turn.role === "assistant" && this.farewell) this.farewell.spoke = true;
        this.options.onSaid(turn);
      },
      handedOver: (request) => this.onHandedOver(request),
      dropped: (reason) => this.onDropped(reason),
    };
  }

  private play(pcm: Buffer): void {
    if (this.pickedUpAt === null || this.isOver) return;
    const now = Date.now();
    const ms = pcm.length / LIVE_BYTES_PER_MS;
    const audible = isAudible(pcm);
    this.silentMs = audible ? 0 : this.silentMs + ms;
    const isSpare = this.silentMs > KEPT_PAUSE_MS && this.playsUntil - now > MAX_QUEUED_PAUSE_MS;
    if (isSpare) return;
    this.playsUntil = Math.max(this.playsUntil, now) + ms;
    if (audible) this.lastSoundAt = this.playsUntil;
    this.options.onAudio(this.toPhone.processChunk(toSamples(pcm)));
  }

  private onUserSpeaking(isSpeaking: boolean): void {
    if (this.pickedUpAt === null || this.isOver) return;
    const now = Date.now();
    const isNewTurn = !this.userIsSpeaking || now - this.userReportedAt > LOST_TURN_END_MS;
    const started = isSpeaking && isNewTurn;
    this.userIsSpeaking = isSpeaking;
    this.userReportedAt = now;
    if (started) {
      this.userTurns += 1;
      this.quietPrompts = 0;
      this.playsUntil = now;
      this.lastSoundAt = now;
      if (this.farewell) this.farewell.since = now;
      this.options.onInterrupted();
    }
    this.lastSoundAt = Math.max(this.lastSoundAt, now);
  }

  private onHandedOver(request: HandedOverRequest): void {
    const { call } = this;
    if (!call || this.pickedUpAt === null || this.isOver) return;
    const { kind, text } = readHandOver(request.text);
    switch (kind) {
      case "finished":
        return this.onFinished(call, text, request.id);
      case "later":
        return this.sayGoodbye(call, { kind: "later", summary: text }, request.id);
      case "machine":
        return this.end({ kind: "nobody" });
      case "question":
        return this.onQuestion(call, text, request.id);
      case "unmarked":
        void this.onUnmarked(call, text, request.id);
    }
  }

  private onQuestion(call: LiveCall, text: string, requestId: string): void {
    if (!text) return call.say(PASEO_SAYS.empty, requestId);
    this.options.onOpenQuestion(text);
    call.say(PASEO_SAYS.noted, requestId);
  }

  /**
   * GPT Live hands over the user's own last words, whatever it was told to write. Those are a
   * question for the agent, or the yes that settles the call.
   */
  private async onUnmarked(call: LiveCall, text: string, requestId: string): Promise<void> {
    if (!text) return call.say(PASEO_SAYS.empty, requestId);
    // The hand-over comes before the turn it is about has been written down.
    const isWritten = this.turns.findLast(({ role }) => role === "user")?.text === text;
    if (!isWritten) this.unwrittenWords = text;
    const transcript = isWritten ? this.turns : [...this.turns, { role: "user" as const, text }];
    const turnsBefore = this.userTurns;
    this.isHandOverPending = true;
    const judged = await this.judge(transcript);
    if (judged === "outdated") return;
    this.isHandOverPending = false;
    if (!judged) return this.onQuestion(call, text, requestId);
    // A user who went on talking is not done, whatever they said before.
    if (this.userTurns === turnsBefore && this.settle(judged, requestId)) return;
    if (judged.lastWordsAsk) {
      // Only the tail may have been handed over. By now the whole turn is often written down.
      const turn = this.turns.findLast(({ role }) => role === "user")?.text;
      const question = turn?.includes(text) ? turn : judged.openQuestions.at(-1);
      return this.onQuestion(call, question ?? text, requestId);
    }
    call.say(PASEO_SAYS.goOn, requestId);
  }

  /** `outdated` when the call went on without waiting for this verdict. */
  private async judge(transcript: readonly SpokenTurn[]): Promise<CallVerdict | null | "outdated"> {
    this.judgements += 1;
    const id = this.judgements;
    const verdict = await this.options.judge({
      questions: this.options.questions,
      transcript: [...transcript],
      timeoutMs: JUDGE_TIMEOUT_MS,
      signal: this.lifetime.signal,
    });
    const isOutdated = this.isOver || this.farewell !== null || id !== this.judgements;
    return isOutdated ? "outdated" : verdict;
  }

  /** Ends the call on a verdict that says so. */
  private settle(verdict: CallVerdict, requestId?: string): boolean {
    if (verdict.state === "open") return false;
    const kind = verdict.state;
    const { call } = this;
    const end = { kind, summary: verdict.summary };
    if (!call) {
      this.end(end);
    } else if (verdict.saidGoodbye) {
      this.farewell = { end, since: Date.now(), spoke: true };
    } else {
      this.sayGoodbye(call, end, requestId);
    }
    return true;
  }

  private async judgeQuietLine(): Promise<void> {
    this.judgedTurns = this.turns.length;
    const turnsBefore = this.userTurns;
    const soundBefore = this.lastSoundAt;
    const judged = await this.judge(this.turns);
    if (!judged || judged === "outdated") return;
    // Someone spoke meanwhile, so it was about a call that has gone on.
    if (this.userTurns !== turnsBefore || this.lastSoundAt !== soundBefore) return;
    this.settle(judged);
  }

  /** A model may think it is done after the first answer, so an early FINISHED is asked about once. */
  private onFinished(call: LiveCall, summary: string, requestId: string): void {
    const isEarly = this.userTurns < Math.max(1, this.options.questions.length);
    if (this.userTurns === 0 || (isEarly && !this.wasAskedToCheck)) {
      this.wasAskedToCheck = true;
      call.say(PASEO_SAYS.notFinished, requestId);
      return;
    }
    this.sayGoodbye(call, { kind: "finished", summary }, requestId);
  }

  private sayGoodbye(call: LiveCall, end: ConversationEnd, requestId?: string): void {
    this.farewell = { end, since: Date.now(), spoke: this.farewell?.spoke ?? false };
    call.say(PASEO_SAYS.goodbye, requestId);
  }

  private onDropped(reason: string): void {
    if (this.isOver) return;
    this.logger.warn({ reason }, "The voice dropped during a phone call");
    this.call = null;
    this.userIsSpeaking = false;
    this.isHandOverPending = false;
    if (this.farewell) return this.end(this.farewell.end);
    if (this.reopened >= MAX_REOPENED) return this.end({ kind: "voice_lost", detail: reason });
    this.reopened += 1;
    void this.open();
  }

  private tick(): void {
    const { farewell, options, pickedUpAt } = this;
    const { timings } = options;
    if (pickedUpAt === null || this.isOver) return;
    const now = Date.now();
    const quietMs = now - this.lastSoundAt;
    if (now - pickedUpAt >= timings.maxCallMs) {
      return this.end(farewell?.end ?? { kind: "time_up" });
    }
    if (farewell) {
      const isSaid = farewell.spoke && quietMs >= timings.goodbyeMs;
      if (isSaid || now - farewell.since >= MAX_GOODBYE_MS) this.end(farewell.end);
      return;
    }
    if (!this.call) return;
    if (!this.wasWarnedOfTime && now - pickedUpAt >= timings.maxCallMs - TIME_WARNING_MS) {
      this.wasWarnedOfTime = true;
      this.call.note(PASEO_SAYS.timeIsShort);
    }
    const hasNews = this.userTurns > 0 && this.turns.length > this.judgedTurns;
    const mayJudge = hasNews && !this.isHandOverPending;
    if (quietMs >= timings.judgeQuietMs && mayJudge) void this.judgeQuietLine();
    if (quietMs < timings.quietMs) return;
    if (this.quietPrompts === QUIET_PROMPTS) {
      return this.end({ kind: this.userTurns > 0 ? "went_quiet" : "nobody" });
    }
    this.quietPrompts += 1;
    this.lastSoundAt = now;
    this.call.say(PASEO_SAYS.quiet);
  }

  private end(end: ConversationEnd): void {
    if (this.isOver) return;
    this.isOver = true;
    if (this.ticker) clearInterval(this.ticker);
    this.options.onEnd(end);
  }
}
