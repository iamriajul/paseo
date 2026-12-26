import type pino from "pino";
import { Pcm16MonoResampler } from "../agent/pcm16-resampler.js";
import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../speech/turn-detection-provider.js";
import { LIVE_SAMPLE_RATE } from "./live-call.js";

const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
// Shorter than the detector's own 800 ms, or a lone "yes" would not wake the call.
const CONFIRM_MS = 300;
// Speech is confirmed about half a second after it began. The rest is margin for a busy host.
const LEAD_IN_BYTES = 1000 * BYTES_PER_MS;
const MICROPHONE_GAP_MS = 500;
// Long enough for the detector to confirm a short last word and to hear the speech end.
const AFTER_PUSH_TO_TALK_MS = 1500;

interface WakeListenerOptions {
  detector: TurnDetectionProvider;
  logger: pino.Logger;
  /** Speech and what came just before it, in order and without repeats. */
  onSpeech(pcm: Buffer): void;
  onFailed(error: unknown): void;
}

/** Listens on the host, without a call, and passes on only the parts of the microphone that hold speech. */
export class WakeListener {
  readonly detector: TurnDetectionProvider;
  /** Settles once the detector hears, or cannot. */
  readonly ready: Promise<void>;
  listeningSince: number | null = null;
  private session: TurnDetectionSession | null = null;
  private resampler: Pcm16MonoResampler | null = null;
  private speaking = false;
  private unsent: Buffer = Buffer.alloc(0);
  private lastHeardAt = 0;
  private closed = false;

  constructor(private readonly options: WakeListenerOptions) {
    this.detector = options.detector;
    // Not started here, so a failure reaches an owner that already holds this listener.
    this.ready = Promise.resolve().then(() => this.open());
  }

  /** The microphone, PCM16 at `LIVE_SAMPLE_RATE`. */
  hear(pcm: Buffer): void {
    const now = Date.now();
    // What a push-to-talk microphone sent earlier is not the lead-in to what it sends now.
    if (this.session && !this.speaking && now - this.lastHeardAt > MICROPHONE_GAP_MS) {
      this.unsent = Buffer.alloc(0);
    }
    this.lastHeardAt = now;
    this.detect(pcm);
    if (this.closed) return;
    if (this.speaking) {
      this.options.onSpeech(pcm);
      return;
    }
    this.unsent = Buffer.concat([this.unsent, pcm]);
    if (this.session) this.trimLeadIn();
  }

  /** Push-to-talk was let go: nothing more arrives, so the detector is given the silence. */
  microphoneReleased(): void {
    this.detect(Buffer.alloc(AFTER_PUSH_TO_TALK_MS * BYTES_PER_MS));
  }

  /** The latest audio that was not passed on, for a call that takes the microphone over. */
  takeUnsent(): Buffer {
    const { unsent } = this;
    this.unsent = Buffer.alloc(0);
    return unsent;
  }

  /** Forgets speech that was still open, as when the microphone was muted in the middle of it. */
  reset(): void {
    this.speaking = false;
    this.unsent = Buffer.alloc(0);
    this.session?.reset();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.session?.close();
    this.session = null;
  }

  private async open(): Promise<void> {
    try {
      const session = this.detector.createSession({
        logger: this.options.logger,
        confirmMs: CONFIRM_MS,
      });
      session.on("speech_started", () => this.speechStarted());
      session.on("speech_stopped", () => {
        this.speaking = false;
      });
      session.on("error", (error) => this.fail(error));
      await session.connect();
      if (this.closed) {
        session.close();
        return;
      }
      this.session = session;
      this.resampler = new Pcm16MonoResampler({
        inputRate: LIVE_SAMPLE_RATE,
        outputRate: session.requiredSampleRate,
      });
      this.listeningSince = Date.now();
      this.detect(this.unsent);
    } catch (error) {
      this.fail(error);
    }
  }

  private detect(pcm: Buffer): void {
    if (!this.session || !this.resampler || pcm.length === 0) return;
    // Copied so the samples start on an even address, which the resampler needs.
    const aligned = Buffer.from(Uint8Array.from(pcm).buffer);
    this.session.appendPcm16(this.resampler.processChunk(aligned));
  }

  private speechStarted(): void {
    if (this.closed || this.speaking) return;
    this.speaking = true;
    this.options.onSpeech(this.takeUnsent());
  }

  private trimLeadIn(): void {
    this.unsent = this.unsent.subarray(Math.max(0, this.unsent.length - LEAD_IN_BYTES));
  }

  private fail(error: unknown): void {
    if (this.closed) return;
    this.close();
    this.options.onFailed(error);
  }
}
