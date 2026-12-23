import { setTimeout as delay } from "node:timers/promises";
import { v4 as uuidv4 } from "uuid";
import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import type { ResolvedGatewayConfig } from "../agent/gateway/config.js";
import { Pcm16MonoResampler } from "../agent/pcm16-resampler.js";
import type { SessionOutboundMessage } from "../messages.js";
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

const RECONNECT_INTERVAL_MS = 3000;
const RECONNECT_BUDGET_MS = 45_000;
const STATUS_INTERVAL_MS = 8000;
const MAX_HISTORY_TURNS = 40;
const MAX_HISTORY_CHARS = 12_000;
const MAX_RESULT_CHARS = 6000;
const MAX_CONTEXT_CHARS = 2000;

/** Tried in order. GPT Live talks and listens at the same time, so it goes first. */
const LIVE_MODELS: OpenLiveCall[] = [openGptLiveCall, openGptRealtimeCall];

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

export interface LiveVoiceConversationOptions {
  agent: LiveVoiceAgent;
  gateway: ResolvedGatewayConfig;
  host: LiveVoiceHost;
  logger: pino.Logger;
  models?: OpenLiveCall[];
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

/**
 * One live voice call with one agent. The live model does the talking; what it hands over goes to
 * the agent as an ordinary message, and the agent's final message is what it speaks about.
 */
export class LiveVoiceConversation {
  private readonly lifetime = new AbortController();
  private readonly history: SpokenTurn[] = [];
  private readonly replyAudio: ReplyAudio;
  private readonly logger: pino.Logger;
  private readonly models: OpenLiveCall[];
  private call: LiveCall | null = null;
  private instructions = "";
  private resampler: { rate: number; resampler: Pcm16MonoResampler } | null = null;
  private stopObserving: (() => void) | null = null;
  private openRequestId: string | undefined;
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
    if (!this.call || pcm.length < 2) return;
    const rate = parseSampleRate(audio.format);
    if (this.resampler?.rate !== rate) {
      this.resampler = {
        rate,
        resampler: new Pcm16MonoResampler({ inputRate: rate, outputRate: LIVE_SAMPLE_RATE }),
      };
    }
    // Copied so the samples start on an even address, which the resampler needs.
    this.call.hear(this.resampler.resampler.processChunk(Buffer.from(Uint8Array.from(pcm).buffer)));
  }

  say(text: string): void {
    this.call?.say(`[AGENT] ${shorten(text, MAX_RESULT_CHARS)}`);
  }

  async stop(): Promise<void> {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.stopObserving?.();
    this.replyAudio.interrupt();
    const call = this.call;
    this.call = null;
    await call?.close();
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
        this.call = call;
        this.logger.info(
          { model: call.model, elapsedMs: Date.now() - startedAt },
          "Live voice call connected",
        );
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
        if (isSpeaking) this.replyAudio.interrupt();
        this.emit({ type: "voice_input_state", payload: { isSpeaking } });
      },
      said: (turn) => {
        this.history.push(turn);
        if (this.history.length > MAX_HISTORY_TURNS) this.history.shift();
      },
      handedOver: (request) => {
        this.handOver(request).catch((error: unknown) =>
          this.logger.error({ err: error }, "Handing a spoken request to the agent failed"),
        );
      },
      dropped: (reason) => {
        this.logger.warn({ reason }, "Live voice call dropped");
        this.call = null;
        this.openRequestId = undefined;
        this.replyAudio.finish();
        this.emit({ type: "voice_input_state", payload: { isSpeaking: false } });
        void this.reconnect();
      },
    };
  }

  private async reconnect(): Promise<void> {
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

  private async handOver(request: HandedOverRequest): Promise<void> {
    const text = request.text || this.lastUserWords();
    if (!text) {
      this.call?.say(
        "[AGENT] The request did not come through. Ask the user to repeat it.",
        request.id,
      );
      return;
    }
    this.openRequestId = request.id;
    const error = await this.options.host.sendLiveSpokenInput(this.options.agent.id, text);
    if (!error) return;
    if (this.openRequestId === request.id) this.openRequestId = undefined;
    this.call?.say(`[AGENT] The request could not be started: ${error}`, request.id);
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
        this.openRequestId = undefined;
        this.call?.note("[STATUS] The work was stopped.");
        return;
      case "permission_requested":
        this.call?.say(
          `[AGENT] An approval is needed in the app before the work can go on: ${event.request.title ?? event.request.name}`,
        );
        return;
      case "timeline":
        if (event.item.type === "tool_call" && event.item.status === "running") {
          this.noteProgress(event.item.name);
        }
    }
  }

  private report(text: string): void {
    const requestId = this.openRequestId;
    this.openRequestId = undefined;
    this.call?.say(`[AGENT] ${shorten(text, MAX_RESULT_CHARS)}`, requestId);
  }

  private noteProgress(tool: string): void {
    const now = Date.now();
    if (now - this.lastStatusAt < STATUS_INTERVAL_MS) return;
    this.lastStatusAt = now;
    this.call?.note(`[STATUS] Still working, now using ${tool}.`);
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

  private emit(message: SessionOutboundMessage): void {
    if (!this.lifetime.signal.aborted) this.options.host.emit(message);
  }
}
