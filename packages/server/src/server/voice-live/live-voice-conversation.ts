import { setTimeout as delay } from "node:timers/promises";
import { v4 as uuidv4 } from "uuid";
import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import type { ResolvedGatewayConfig } from "../agent/gateway/config.js";
import { Pcm16MonoResampler } from "../agent/pcm16-resampler.js";
import type { SessionOutboundMessage } from "../messages.js";
import type { TurnDetectionProvider } from "../speech/turn-detection-provider.js";
import { openGptLiveCall } from "./gpt-live-call.js";
import { openGptRealtimeCall } from "./gpt-realtime-call.js";
import {
  LIVE_SAMPLE_RATE,
  LiveVoiceLimitError,
  type HandedOverRequest,
  type LiveCall,
  type LiveCallEvents,
  type OpenLiveCall,
  type SpokenTurn,
} from "./live-call.js";
import { buildLiveVoiceInstructions } from "./prompts.js";
import { ReplyAudio } from "./reply-audio.js";
import { WakeListener } from "./wake-listener.js";

const RECONNECT_INTERVAL_MS = 3000;
const RECONNECT_BUDGET_MS = 45_000;
const STATUS_INTERVAL_MS = 8000;
const MAX_HISTORY_TURNS = 40;
const MAX_HISTORY_CHARS = 12_000;
const MAX_RESULT_CHARS = 6000;
const MAX_CONTEXT_CHARS = 2000;
// The wake listener runs beside the call this long before taking over, so a word that starts as the
// call closes is not missed.
const LISTENER_OVERLAP_MS = 1000;
// How soon a changed setting reaches a call that is already quiet.
const SETTING_CHECK_MS = 10_000;
// A user turn whose end never arrived must not keep a silent call open for good.
const LOST_TURN_END_MS = 120_000;
// Older speech than this would reach the model too late to be worth answering.
const MAX_HELD_SPEECH_BYTES = 20 * LIVE_SAMPLE_RATE * 2;

/** Tried in order. GPT Live talks and listens at the same time, so it goes first. */
export const LIVE_MODELS: OpenLiveCall[] = [openGptLiveCall, openGptRealtimeCall];

export interface LiveVoiceAgent {
  id: string;
  title: string | null;
  cwd: string;
}

export interface LiveVoiceHost {
  emit(message: SessionOutboundMessage): void;
  /** Resolves to an error message when the agent did not take the request. */
  sendLiveSpokenInput(agentId: string, text: string): Promise<string | null>;
  observeAgent(agentId: string, listener: (event: AgentStreamEvent) => void): () => void;
  getLastAssistantMessage(agentId: string, turnId?: string): Promise<string | null>;
}

export interface LiveVoiceSettings {
  gateway: ResolvedGatewayConfig;
  /** How long a call stays open while nobody speaks; null keeps it open. */
  restAfterMs: number | null;
}

export interface LiveVoiceConversationOptions {
  agent: LiveVoiceAgent;
  gateway: ResolvedGatewayConfig;
  host: LiveVoiceHost;
  logger: pino.Logger;
  models?: OpenLiveCall[];
  /** Read again on each use, so a changed setting applies to a running conversation. */
  restAfterMs?: () => number | null;
  /** Hears the user while no call is open. Without one the call stays open. */
  turnDetection?: () => TurnDetectionProvider | null;
  /** The call dropped and could not be opened again. */
  onEnded?: () => void;
  reconnectBudgetMs?: number;
}

/** Keeps the start, where the outcome usually is, and the end, where the question usually is. */
function shorten(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.6);
  return `${text.slice(0, head)}\n[...]\n${text.slice(text.length - (limit - head))}`;
}

function parseSampleRate(format: string): number {
  return Number(/rate=(\d+)/i.exec(format)?.[1] ?? 16_000);
}

type Line =
  /** No call yet, or one is being opened. */
  | { state: "closed" }
  | {
      state: "open";
      call: LiveCall;
      openedAt: number;
      /** Speech held while the call opened is still playing, so the microphone queues behind it. */
      catchingUp: boolean;
    }
  /** No call, because nobody was speaking. The wake listener has the microphone. */
  | { state: "resting"; since: number };

/** A request the model handed over. Its id means nothing to any later call. */
interface OpenRequest {
  id: string;
  call: LiveCall | null;
}

/**
 * One live voice conversation with one agent. The live model does the talking; what it hands over
 * goes to the agent as an ordinary message, and the agent's final message is what it speaks about.
 *
 * An open call counts against the user's plan even in silence, so a quiet one is closed and opened
 * again when the user speaks or the agent has something to say.
 */
export class LiveVoiceConversation {
  private readonly lifetime = new AbortController();
  private readonly history: SpokenTurn[] = [];
  private readonly replyAudio: ReplyAudio;
  private readonly logger: pino.Logger;
  private readonly models: OpenLiveCall[];
  private line: Line = { state: "closed" };
  private instructions = "";
  private resampler: { rate: number; resampler: Pcm16MonoResampler } | null = null;
  private stopObserving: (() => void) | null = null;
  private openRequest: OpenRequest | undefined;
  private listener: WakeListener | null = null;
  /** The detector that failed. A new one, as after a settings change, gets its own chance. */
  private failedDetector: TurnDetectionProvider | null = null;
  private missingDetectorLogged = false;
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private lastActivityAt = 0;
  private userTurnOpen = false;
  /** Speech and results that arrived while no call was open. */
  private heldSpeech: Buffer = Buffer.alloc(0);
  private heldResults: string[] = [];
  private lastStatusAt = 0;

  constructor(private readonly options: LiveVoiceConversationOptions) {
    this.logger = options.logger.child({ component: "live-voice", agentId: options.agent.id });
    this.models = options.models ?? LIVE_MODELS;
    this.replyAudio = new ReplyAudio((message) => this.emit(message));
  }

  async start(): Promise<void> {
    const { agent, host } = this.options;
    const latest = await host.getLastAssistantMessage(agent.id);
    this.instructions = buildLiveVoiceInstructions({
      title: agent.title,
      cwd: agent.cwd,
      latestMessage: latest ? shorten(latest, MAX_CONTEXT_CHARS) : null,
    });
    await this.connect();
    this.stopObserving = host.observeAgent(agent.id, (event) => {
      this.onAgentEvent(event).catch((error: unknown) =>
        this.logger.warn({ err: error }, "Passing agent progress to the voice call failed"),
      );
    });
  }

  hear(audio: { base64: string; format: string }): void {
    const pcm = Buffer.from(audio.base64, "base64");
    if (pcm.length < 2) {
      // The app sends an empty chunk when push-to-talk is let go.
      this.listener?.microphoneReleased();
      return;
    }
    const rate = parseSampleRate(audio.format);
    if (this.resampler?.rate !== rate) {
      this.resampler = {
        rate,
        resampler: new Pcm16MonoResampler({ inputRate: rate, outputRate: LIVE_SAMPLE_RATE }),
      };
    }
    // Copied so the samples start on an even address, which the resampler needs.
    this.route(this.resampler.resampler.processChunk(Buffer.from(Uint8Array.from(pcm).buffer)));
  }

  say(text: string): void {
    this.tell(shorten(text, MAX_RESULT_CHARS));
  }

  /** Tells an app that came back that the call is resting. */
  announceRest(): void {
    if (this.line.state === "resting") this.emitInputState({ isSpeaking: false, isResting: true });
  }

  async stop(): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.stopObserving?.();
    this.replyAudio.interrupt();
    const { line } = this;
    this.line = { state: "closed" };
    this.closeListener();
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    this.heldSpeech = Buffer.alloc(0);
    this.heldResults = [];
    if (line.state === "open") await line.call.close();
  }

  private route(pcm: Buffer): void {
    if (this.listener && this.listener.detector !== this.findDetector()) this.replaceListener();
    const { line, listener } = this;
    if (line.state !== "open") {
      listener?.hear(pcm);
      return;
    }
    if (line.catchingUp) {
      if (listener && line.call.isBehind()) {
        // Only speech joins the queue, so each pause of the user shortens it.
        listener.hear(pcm);
        return;
      }
      line.catchingUp = false;
      if (listener) line.call.hear(listener.takeUnsent());
      this.closeListener();
    }
    line.call.hear(pcm);
    this.listener?.hear(pcm);
  }

  /** Has the model tell the user something, on a new call if none is open. */
  private tell(text: string, request?: OpenRequest): void {
    const { line } = this;
    const message = `[AGENT] ${text}`;
    if (line.state === "open") {
      line.call.say(message, request?.call === line.call ? request.id : undefined);
      this.noteActivity();
      return;
    }
    if (this.lifetime.signal.aborted) return;
    this.heldResults.push(message);
    this.wake("agent");
  }

  private noteActivity(): void {
    this.lastActivityAt = Date.now();
    if (this.line.state === "open" && !this.line.catchingUp) this.closeListener();
    if (!this.quietTimer) this.watchQuiet();
  }

  /** Rests the call once it has been quiet for long enough, or looks again when it may have been. */
  private watchQuiet(): void {
    if (this.quietTimer) clearTimeout(this.quietTimer);
    this.quietTimer = null;
    const restAfterMs = this.options.restAfterMs?.() ?? null;
    const { line, listener } = this;
    if (line.state !== "open") return;
    if (restAfterMs === null) {
      this.watchQuietIn(SETTING_CHECK_MS);
      return;
    }

    const quietFor = this.userTurnOpen ? Math.max(restAfterMs, LOST_TURN_END_MS) : restAfterMs;
    const restAt = Math.max(this.lastActivityAt, this.replyAudio.playsUntil()) + quietFor;
    let nextStepAt = restAt - LISTENER_OVERLAP_MS;
    if (listener) {
      // Still starting; it calls back here when it hears.
      if (listener.listeningSince === null) return;
      nextStepAt = Math.max(restAt, listener.listeningSince + LISTENER_OVERLAP_MS);
    }
    const waitMs = nextStepAt - Date.now();
    if (waitMs > 0) {
      this.watchQuietIn(Math.min(waitMs, SETTING_CHECK_MS));
    } else if (listener) {
      this.rest(line, listener);
    } else {
      this.openListener();
    }
  }

  private watchQuietIn(ms: number): void {
    this.quietTimer = setTimeout(() => this.watchQuiet(), ms);
  }

  private rest(line: Extract<Line, { state: "open" }>, listener: WakeListener): void {
    if (line.catchingUp) listener.reset();
    this.line = { state: "resting", since: Date.now() };
    this.openRequest = undefined;
    this.userTurnOpen = false;
    this.logger.info(
      { model: line.call.model, callMs: Date.now() - line.openedAt },
      "Live voice call resting: nobody is speaking",
    );
    this.emitInputState({ isSpeaking: false, isResting: true });
    line.call
      .close()
      .catch((error: unknown) =>
        this.logger.warn({ err: error }, "Closing a quiet voice call failed"),
      );
  }

  private wake(reason: "speech" | "agent" | "no detector"): void {
    const { line } = this;
    if (line.state !== "resting") return;
    this.logger.info({ reason, restedMs: Date.now() - line.since }, "Live voice call waking");
    this.line = { state: "closed" };
    this.emitInputState({ isSpeaking: false });
    void this.openAgain();
  }

  private findDetector(): TurnDetectionProvider | null {
    const detector = this.options.turnDetection?.() ?? null;
    return detector === this.failedDetector ? null : detector;
  }

  private openListener(): void {
    const detector = this.findDetector();
    if (!detector) {
      if (!this.missingDetectorLogged) {
        this.logger.warn(
          "Speech detection is not available on this host, so the quiet voice call stays open",
        );
      }
      this.missingDetectorLogged = true;
      return;
    }
    const listener = new WakeListener({
      detector,
      logger: this.logger,
      onSpeech: (pcm) => this.onHeldSpeech(pcm),
      onFailed: (error) => {
        this.logger.warn({ err: error }, "Speech detection failed, so the voice call stays open");
        this.failedDetector = detector;
        this.listener = null;
        this.wake("no detector");
      },
    });
    this.listener = listener;
    void listener.ready.then(() => {
      if (this.listener === listener) this.watchQuiet();
      return undefined;
    });
  }

  private replaceListener(): void {
    this.closeListener();
    this.openListener();
    if (!this.listener) this.wake("no detector");
  }

  private closeListener(): void {
    this.listener?.close();
    this.listener = null;
  }

  private onHeldSpeech(pcm: Buffer): void {
    const { line } = this;
    if (line.state === "open") {
      if (line.catchingUp) line.call.replay(pcm);
      this.noteActivity();
      return;
    }
    const held = Buffer.concat([this.heldSpeech, pcm]);
    this.heldSpeech = held.subarray(Math.max(0, held.length - MAX_HELD_SPEECH_BYTES));
    this.wake("speech");
  }

  private onConnected(call: LiveCall): void {
    this.line = {
      state: "open",
      call,
      openedAt: Date.now(),
      catchingUp: this.listener !== null,
    };
    if (this.heldSpeech.length > 0) call.replay(this.heldSpeech);
    this.heldSpeech = Buffer.alloc(0);
    for (const result of this.heldResults.splice(0)) call.say(result);
    this.noteActivity();
  }

  private async connect(): Promise<void> {
    const failures: unknown[] = [];
    for (const open of this.models) {
      this.lifetime.signal.throwIfAborted();
      const startedAt = Date.now();
      try {
        const call = await open({
          gateway: this.options.gateway,
          instructions: this.instructions,
          history: this.recentHistory(),
          events: this.callEvents(),
          signal: this.lifetime.signal,
          logger: this.logger,
        });
        if (this.lifetime.signal.aborted) {
          await call.close();
          this.lifetime.signal.throwIfAborted();
        }
        this.logger.info(
          { model: call.model, elapsedMs: Date.now() - startedAt },
          "Live voice call connected",
        );
        this.onConnected(call);
        return;
      } catch (error) {
        this.lifetime.signal.throwIfAborted();
        this.logger.warn({ err: error }, "A live voice model could not be reached");
        failures.push(error);
      }
    }
    const limit = failures.find((failure) => failure instanceof LiveVoiceLimitError);
    throw new Error(getErrorMessage(limit ?? failures.at(-1)), {
      cause: new AggregateError(failures, "No live voice model could be reached"),
    });
  }

  private callEvents(): LiveCallEvents {
    return {
      audio: (pcm) => this.replyAudio.push(pcm),
      userSpeaking: (isSpeaking) => {
        const changed = this.userTurnOpen !== isSpeaking;
        this.userTurnOpen = isSpeaking;
        this.noteActivity();
        if (!changed) return;
        if (isSpeaking) this.replyAudio.interrupt();
        // The end of a turn brings the rest forward, so the running timer is too late.
        this.watchQuiet();
        this.emitInputState({ isSpeaking });
      },
      said: (turn) => {
        this.history.push(turn);
        if (this.history.length > MAX_HISTORY_TURNS) this.history.shift();
        this.noteActivity();
      },
      handedOver: (request) => {
        this.handOver(request).catch((error: unknown) =>
          this.logger.error({ err: error }, "Handing a spoken request to the agent failed"),
        );
      },
      dropped: (reason) => {
        this.logger.warn({ reason }, "Live voice call dropped");
        this.line = { state: "closed" };
        this.openRequest = undefined;
        this.userTurnOpen = false;
        this.replyAudio.finish();
        this.emitInputState({ isSpeaking: false });
        void this.openAgain();
      },
    };
  }

  private async openAgain(): Promise<void> {
    const giveUpAt = Date.now() + (this.options.reconnectBudgetMs ?? RECONNECT_BUDGET_MS);
    const { signal } = this.lifetime;
    for (;;) {
      try {
        return await this.connect();
      } catch (error) {
        if (signal.aborted) return;
        if (Date.now() + RECONNECT_INTERVAL_MS > giveUpAt) {
          this.reportEnded(getErrorMessage(error));
          await this.stop();
          this.options.onEnded?.();
          return;
        }
      }
      await delay(RECONNECT_INTERVAL_MS, undefined, { signal }).catch(() => undefined);
      if (signal.aborted) return;
    }
  }

  private reportEnded(reason: string): void {
    this.emit({
      type: "activity_log",
      payload: {
        id: uuidv4(),
        timestamp: new Date(),
        type: "error",
        content: `The voice call ended: ${reason}`,
        // `voiceAbortFailed` is what apps before live voice show as an error.
        metadata: { voiceAbortFailed: true, liveVoiceEnded: true },
      },
    });
  }

  private async handOver({ id, text: words }: HandedOverRequest): Promise<void> {
    const call = this.line.state === "open" ? this.line.call : null;
    const request: OpenRequest = { id, call };
    this.noteActivity();
    const text = words || this.lastUserWords();
    if (!text) {
      this.tell("The request did not come through. Ask the user to repeat it.", request);
      return;
    }
    this.openRequest = request;
    const error = await this.options.host.sendLiveSpokenInput(this.options.agent.id, text);
    if (!error) return;
    if (this.openRequest === request) this.openRequest = undefined;
    this.tell(`The request could not be started: ${error}`, request);
  }

  private async onAgentEvent(event: AgentStreamEvent): Promise<void> {
    switch (event.type) {
      case "turn_completed": {
        if (event.nextTurnPending) return;
        const text = await this.options.host.getLastAssistantMessage(
          this.options.agent.id,
          event.turnId,
        );
        this.report(text?.trim() || "The work finished without a written result.");
        return;
      }
      case "turn_failed":
        this.report(`The work stopped with an error: ${event.error}`);
        return;
      case "turn_canceled":
        if (event.nextTurnPending) return;
        this.openRequest = undefined;
        this.note("[STATUS] The work was stopped.");
        return;
      case "permission_requested":
        this.tell(
          `An approval is needed in the app before the work can go on: ${event.request.title ?? event.request.name}`,
        );
        return;
      case "timeline":
        if (event.item.type === "tool_call" && event.item.status === "running") {
          this.noteProgress(event.item.name);
        }
    }
  }

  private report(text: string): void {
    const request = this.openRequest;
    this.openRequest = undefined;
    this.tell(shorten(text, MAX_RESULT_CHARS), request);
  }

  /** Background for the model. Not worth opening a call for, nor keeping one open. */
  private note(text: string): void {
    if (this.line.state === "open") this.line.call.note(text);
  }

  private noteProgress(tool: string): void {
    const now = Date.now();
    if (now - this.lastStatusAt < STATUS_INTERVAL_MS) return;
    this.lastStatusAt = now;
    this.note(`[STATUS] Still working, now using ${tool}.`);
  }

  private lastUserWords(): string {
    return this.history.findLast((turn) => turn.role === "user")?.text ?? "";
  }

  private recentHistory(): SpokenTurn[] {
    const recent: SpokenTurn[] = [];
    let size = 0;
    for (const turn of this.history.toReversed()) {
      size += turn.text.length;
      if (size > MAX_HISTORY_CHARS) break;
      recent.unshift(turn);
    }
    return recent;
  }

  private emitInputState(payload: { isSpeaking: boolean; isResting?: boolean }): void {
    this.emit({ type: "voice_input_state", payload });
  }

  private emit(message: SessionOutboundMessage): void {
    if (!this.lifetime.signal.aborted) this.options.host.emit(message);
  }
}
