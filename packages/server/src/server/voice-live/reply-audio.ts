import { v4 as uuidv4 } from "uuid";
import type { SessionOutboundMessage } from "../messages.js";
import { LIVE_SAMPLE_RATE } from "./live-call.js";

const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
const AUDIBLE_PEAK = 150;
const REPLY_GAP_MS = 700;
/**
 * Tells the app to join chunks without gaps. An app that does not know the format reads it as
 * `audio/pcm-stream`, which it plays as PCM one chunk after another.
 */
export const LIVE_AUDIO_FORMAT = "pcm-stream";

export function isAudible(pcm: Buffer): boolean {
  for (let offset = 0; offset + 1 < pcm.length; offset += 2) {
    if (Math.abs(pcm.readInt16LE(offset)) > AUDIBLE_PEAK) return true;
  }
  return false;
}

/**
 * Cuts the model's audio into replies. GPT Live streams without a break, silence included, and the
 * app shows "speaking" for as long as a reply is open.
 */
export class ReplyAudio {
  private reply: { id: string; nextChunk: number; silentMs: number } | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private playedAt = 0;

  constructor(private readonly emit: (message: SessionOutboundMessage) => void) {}

  push(pcm: Buffer): void {
    const audible = isAudible(pcm);
    if (!this.reply) {
      if (!audible) return;
      this.reply = { id: uuidv4(), nextChunk: 0, silentMs: 0 };
    }
    this.reply.silentMs = audible ? 0 : this.reply.silentMs + pcm.length / BYTES_PER_MS;
    const isLast = this.reply.silentMs >= REPLY_GAP_MS;
    this.emitChunk(this.reply, pcm, isLast);
    if (isLast) this.forget();
    else this.restartIdleTimer();
  }

  /** When the app will have played what it was sent. GPT Realtime sends faster than it plays. */
  playsUntil(): number {
    return this.playedAt;
  }

  /** The user cut in: the app drops what it holds, and later audio is a new reply. */
  interrupt(): void {
    this.playedAt = 0;
    this.forget();
  }

  finish(): void {
    if (this.reply) this.emitChunk(this.reply, Buffer.alloc(20 * BYTES_PER_MS), true);
    this.forget();
  }

  private forget(): void {
    this.reply = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private restartIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.finish(), REPLY_GAP_MS);
  }

  private emitChunk(
    reply: { id: string; nextChunk: number },
    pcm: Buffer,
    isLastChunk: boolean,
  ): void {
    const chunkIndex = reply.nextChunk;
    reply.nextChunk += 1;
    this.playedAt = Math.max(this.playedAt, Date.now()) + pcm.length / BYTES_PER_MS;
    this.emit({
      type: "audio_output",
      payload: {
        id: `${reply.id}:${chunkIndex}`,
        groupId: reply.id,
        chunkIndex,
        isLastChunk,
        audio: pcm.toString("base64"),
        format: LIVE_AUDIO_FORMAT,
        isVoiceMode: true,
      },
    });
  }
}
