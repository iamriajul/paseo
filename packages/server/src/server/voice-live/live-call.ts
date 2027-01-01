import type pino from "pino";
import type { ResolvedGatewayConfig } from "../agent/gateway/config.js";

/** Both live models take and give mono PCM16 at this rate. */
export const LIVE_SAMPLE_RATE = 24_000;

export interface SpokenTurn {
  role: "user" | "assistant";
  text: string;
}

export interface HandedOverRequest {
  id: string;
  /** The model's wording of the request; empty when it gave none. */
  text: string;
}

export interface LiveCallEvents {
  audio(pcm: Buffer): void;
  /** May repeat `true` while the turn goes on. */
  userSpeaking(isSpeaking: boolean): void;
  said(turn: SpokenTurn): void;
  /** The model passed work on to the coding agent. */
  handedOver(request: HandedOverRequest): void;
  /** The call ended without `close()` being called. */
  dropped(reason: string): void;
}

/** One open call to a live voice model. */
export interface LiveCall {
  readonly model: string;
  /** The user's microphone, PCM16 at `LIVE_SAMPLE_RATE`. */
  hear(pcm: Buffer): void;
  /** Speech from before the call opened. It is played in full, and the live microphone waits. */
  replay(pcm: Buffer): void;
  /** Whether replayed speech is still on its way to the model. */
  isBehind(): boolean;
  /** Gives the model something to tell the user, once nobody is talking. */
  say(text: string, requestId?: string): void;
  /** Gives the model background it keeps to itself until asked. */
  note(text: string): void;
  close(): Promise<void>;
}

/** How a model that takes tools is told to hand something over. GPT Live has this built in. */
export interface HandOverTool {
  description: string;
  requestDescription: string;
  /** What the model reads once it handed something over. */
  accepted: string;
}

export interface OpenLiveCallOptions {
  gateway: ResolvedGatewayConfig;
  instructions: string;
  history: SpokenTurn[];
  /** What the hand-over is for, when it is not a request to the coding agent. */
  handOver?: HandOverTool;
  events: LiveCallEvents;
  signal: AbortSignal;
  logger: pino.Logger;
}

export type OpenLiveCall = (options: OpenLiveCallOptions) => Promise<LiveCall>;

/** The ChatGPT plan's live voice is used up. */
export class LiveVoiceLimitError extends Error {
  constructor(
    message: string,
    readonly resetsAt: Date | null,
  ) {
    super(message);
    this.name = "LiveVoiceLimitError";
  }
}
