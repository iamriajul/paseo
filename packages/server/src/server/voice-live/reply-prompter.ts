// After the user stops, the model answers by itself, with everything it was given while they spoke.
const AFTER_USER_MS = 1500;
// How long a prompted reply may take to start before another prompt is allowed.
const REPLY_START_MS = 5000;
const LOST_TURN_END_MS = 4000;

/**
 * Decides when to ask the model to speak about what it was just given. Asking while the user or the
 * model is talking is refused by the model or talks over the user, so the prompt waits its turn.
 */
export class ReplyPrompter {
  private pending = false;
  private speaking = false;
  private quietUntil = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly prompt: () => void) {}

  request(): void {
    this.pending = true;
    this.settle();
  }

  userSpoke(): void {
    this.waitFor(LOST_TURN_END_MS);
  }

  userFinished(): void {
    this.quietUntil = 0;
    this.waitFor(AFTER_USER_MS);
  }

  replyStarted(): void {
    this.speaking = true;
    this.quietUntil = 0;
  }

  replyFinished(): void {
    this.speaking = false;
    this.settle();
  }

  /** The model was already replying when it was asked to. */
  refused(): void {
    this.pending = true;
    this.waitFor(AFTER_USER_MS);
  }

  stop(): void {
    this.pending = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private waitFor(ms: number): void {
    this.quietUntil = Math.max(this.quietUntil, Date.now() + ms);
    this.settle();
  }

  private settle(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending || this.speaking) return;
    const wait = this.quietUntil - Date.now();
    if (wait > 0) {
      this.timer = setTimeout(() => this.settle(), wait);
      return;
    }
    this.pending = false;
    this.quietUntil = Date.now() + REPLY_START_MS;
    this.prompt();
  }
}
