import type {
  PhoneCallsLinkMethod,
  PhoneLinkStatus,
  PhoneLinkState,
} from "@getpaseo/protocol/messages";

/** Phone audio is mono PCM16 at this rate, both ways. */
export const PHONE_SAMPLE_RATE = 16_000;

export type PhoneLink = Omit<PhoneLinkStatus, "state"> & { state: PhoneLinkState };

export interface PhoneHangup {
  reason: "hangup_local" | "hangup_remote" | "declined" | "busy" | "no_answer" | "failed";
  detail?: string;
}

export interface PhoneLineEvents {
  ringing(): void;
  answered(): void;
  audio(pcm: Buffer): void;
  /** Comes exactly once, last. */
  ended(hangup: PhoneHangup): void;
}

/** One call from dialing until `ended`. */
export interface PhoneLine {
  /** Queues sound for the user. The channel plays it at the pace it was recorded. */
  play(pcm: Buffer): void;
  /** Drops what is queued, when the user talks over it. */
  clear(): void;
  /** `afterQueued` plays what is queued first. */
  hangUp(options: { afterQueued: boolean }): void;
}

/** A way to ring the user. WhatsApp is the only one. */
export interface PhoneChannel {
  readonly supported: boolean;
  getLink(): PhoneLink;
  onLinkChange(listener: () => void): () => void;
  /** Connects a number linked earlier. */
  connect(): void;
  /** Shows a QR code or a code to type, as changes of the link. */
  startLink(method: PhoneCallsLinkMethod): void;
  cancelLink(): void;
  unlink(): Promise<void>;
  /** The only number `dial` may reach. */
  allowNumber(number: string | null): void;
  dial(
    call: { callId: string; to: string; ringTimeoutMs: number },
    events: PhoneLineEvents,
  ): PhoneLine;
  close(): Promise<void>;
}
