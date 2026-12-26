import { LIVE_SAMPLE_RATE } from "./live-call.js";

const FRAME_MS = 20;
export const MICROPHONE_FRAME_BYTES = ((LIVE_SAMPLE_RATE * FRAME_MS) / 1000) * 2;
// Audio held longer than this delays every later word by as much, so the oldest is dropped. It has
// to outlast one capture block: the web app sends about 85 ms at a time.
const MAX_BACKLOG_BYTES = MICROPHONE_FRAME_BYTES * 15;
const SILENCE = Buffer.alloc(MICROPHONE_FRAME_BYTES);

/**
 * Turns microphone audio that arrives in bursts into one 20 ms frame every 20 ms. A muted or
 * push-to-talk microphone sends nothing, and the model needs silence to hear that a turn ended.
 */
export class MicrophoneClock {
  private queued = Buffer.alloc(0);
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly startedAt = performance.now();
  private framesSent = 0;

  constructor(private readonly send: (frame: Buffer) => void) {
    this.timer = setInterval(() => this.tick(), FRAME_MS);
  }

  feed(pcm: Buffer): void {
    const queued = Buffer.concat([this.queued, pcm]);
    this.queued = queued.subarray(Math.max(0, queued.length - MAX_BACKLOG_BYTES));
  }

  /** Queues speech recorded before the call was open. All of it is played, at the pace it was said. */
  replay(pcm: Buffer): void {
    this.queued = Buffer.concat([this.queued, pcm]);
  }

  isBehind(): boolean {
    return this.queued.length > 0;
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private tick(): void {
    const due = Math.floor((performance.now() - this.startedAt) / FRAME_MS);
    // A stalled event loop is caught up on, up to what the backlog can hold.
    this.framesSent = Math.max(this.framesSent, due - 15);
    for (; this.framesSent < due; this.framesSent += 1) this.send(this.nextFrame());
  }

  private nextFrame(): Buffer {
    if (this.queued.length === 0) return SILENCE;
    const frame = Buffer.alloc(MICROPHONE_FRAME_BYTES);
    this.queued.copy(frame);
    this.queued = this.queued.subarray(MICROPHONE_FRAME_BYTES);
    return frame;
  }
}
