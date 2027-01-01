import { rm } from "node:fs/promises";
import path from "node:path";
import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type { PhoneCallsLinkMethod } from "@getpaseo/protocol/messages";
import { ensurePrivateDirectory } from "../../private-files.js";
import type {
  PhoneChannel,
  PhoneHangup,
  PhoneLine,
  PhoneLineEvents,
  PhoneLink,
} from "../channel.js";
import { installHelper } from "./helper-install.js";
import { startHelper, type HelperEvent, type HelperProcess } from "./helper-process.js";
import { HELPER_RELEASE, helperDownloadUrl, resolveHelperTarget } from "./helper-release.js";

const FIRST_RESTART_MS = 1000;
const MAX_RESTART_MS = 60_000;
const CONNECT_TIMEOUT_MS = 30_000;
const UNLINK_TIMEOUT_MS = 5000;
const PROBLEM_MAX_AGE_MS = 10_000;
/** How long the program may take to hang up. Queued sound is played first. */
const HANG_UP_TIMEOUT_MS = 30_000;
/** The program ends a call nobody answers by itself. This is for when it does not. */
const LOST_RING_MS = 20_000;

export interface WhatsAppChannelOptions {
  /** Holds the program and WhatsApp's session, readable by this user only. */
  directory: string;
  /** Runs this program instead of the published one. */
  helperPath?: string;
  logger: pino.Logger;
  /** The linked number, or null once it is gone. */
  onLinked(account: string | null): void;
}

interface OpenCall {
  callId: string;
  to: string;
  ringTimeoutMs: number;
  events: PhoneLineEvents;
  dialed: boolean;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Calls over WhatsApp through a separate program. It runs while a number is linked or being
 * linked, and is started again when it stops.
 */
export class WhatsAppChannel implements PhoneChannel {
  readonly supported: boolean;
  private link: PhoneLink = { state: "unlinked" };
  private readonly listeners = new Set<() => void>();
  private readonly lifetime = new AbortController();
  private readonly logger: pino.Logger;
  private readonly stateDirectory: string;
  private helper: HelperProcess | null = null;
  private isReady = false;
  private isStarting = false;
  private stopping: Promise<void> = Promise.resolve();
  /** The program reports its link once when it starts, before it has read a request to pair. */
  private hasReportedLink = false;
  private linked = false;
  private pairing: PhoneCallsLinkMethod | null = null;
  private allowedNumber: string | null = null;
  private restartDelayMs = FIRST_RESTART_MS;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private call: OpenCall | null = null;
  private onUnlinked: (() => void) | null = null;
  private problem: { message: string; at: number } | null = null;

  constructor(private readonly options: WhatsAppChannelOptions) {
    this.logger = options.logger.child({ component: "whatsapp-call" });
    this.stateDirectory = path.join(options.directory, "whatsapp");
    this.supported =
      options.helperPath !== undefined ||
      resolveHelperTarget(process.platform, process.arch) !== null;
  }

  getLink(): PhoneLink {
    return this.link;
  }

  onLinkChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  connect(): void {
    this.linked = true;
    this.setLink({ state: "starting" });
    this.run();
  }

  startLink(method: PhoneCallsLinkMethod): void {
    this.pairing = method;
    this.restartDelayMs = FIRST_RESTART_MS;
    this.setLink({ state: "starting" });
    // A fresh program also ends a pairing that is under way with the other method.
    void this.stopHelper();
    this.run();
  }

  cancelLink(): void {
    if (!this.pairing) return;
    this.pairing = null;
    this.helper?.send({ type: "cancel_pair" });
    this.setLink({ state: "unlinked" });
    void this.stopHelper();
  }

  async unlink(): Promise<void> {
    if (this.helper && this.isReady) {
      const unlinked = new Promise<void>((resolve) => {
        this.onUnlinked = resolve;
        setTimeout(resolve, UNLINK_TIMEOUT_MS);
      });
      this.helper.send({ type: "unlink" });
      await unlinked;
      this.onUnlinked = null;
    }
    this.pairing = null;
    // Such as that WhatsApp could not be told, so the phone still lists the device.
    this.forgetAccount({ state: "unlinked", error: this.recentProblem() });
    await this.stopHelper();
    await rm(this.stateDirectory, { recursive: true, force: true });
  }

  allowNumber(number: string | null): void {
    if (number === this.allowedNumber) return;
    this.allowedNumber = number;
    // The program takes the number when it starts.
    if (!this.helper) return;
    if (this.linked) this.setLink({ state: "starting", account: this.link.account });
    void this.stopHelper();
    this.run();
  }

  dial(
    { callId, to, ringTimeoutMs }: { callId: string; to: string; ringTimeoutMs: number },
    events: PhoneLineEvents,
  ): PhoneLine {
    if (this.call) throw new Error("Another call is running");
    const timer = setTimeout(
      () => this.endCall({ reason: "failed", detail: "WhatsApp did not connect" }),
      CONNECT_TIMEOUT_MS,
    );
    this.call = { callId, to, ringTimeoutMs, events, dialed: false, timer };
    this.dialWhenConnected();
    return {
      play: (pcm) => this.helper?.send({ type: "audio", callId, pcm: pcm.toString("base64") }),
      clear: () => this.helper?.send({ type: "clear_audio", callId }),
      hangUp: ({ afterQueued }) => {
        const { call } = this;
        if (call?.callId !== callId) return;
        if (!call.dialed) return this.endCall({ reason: "hangup_local" });
        this.helper?.send({ type: "hangup", callId, afterQueued });
        clearTimeout(call.timer);
        call.timer = setTimeout(() => this.endCall({ reason: "hangup_local" }), HANG_UP_TIMEOUT_MS);
      },
    };
  }

  async close(): Promise<void> {
    this.lifetime.abort();
    await this.stopHelper();
  }

  private setLink(link: PhoneLink): void {
    this.link = link;
    for (const listener of this.listeners) listener();
  }

  private isNeeded(): boolean {
    return !this.lifetime.signal.aborted && (this.linked || this.pairing !== null);
  }

  private run(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    if (!this.isNeeded() || this.helper || this.isStarting) return;
    this.isStarting = true;
    this.launch()
      .catch((error: unknown) => {
        this.logger.warn({ err: error }, "The call program could not be started");
        this.onStopped(getErrorMessage(error));
      })
      .finally(() => {
        this.isStarting = false;
      });
  }

  private async launch(): Promise<void> {
    const program = this.options.helperPath ?? (await this.install());
    // Two programs must never share WhatsApp's session.
    await this.stopping;
    if (!this.isNeeded()) return;
    ensurePrivateDirectory(this.stateDirectory);
    this.hasReportedLink = false;
    const helper = startHelper({
      program,
      stateDirectory: this.stateDirectory,
      allowedNumber: this.allowedNumber,
      logger: this.logger,
      onEvent: (event) => {
        if (this.helper === helper) this.onEvent(event);
      },
      onExit: (reason) => {
        if (this.helper !== helper) return;
        this.helper = null;
        this.isReady = false;
        this.onStopped(reason);
      },
    });
    this.helper = helper;
  }

  private install(): Promise<string> {
    const target = resolveHelperTarget(process.platform, process.arch);
    if (!target) throw new Error("Calls do not work on this kind of computer yet");
    const { version, sha256 } = HELPER_RELEASE;
    return installHelper({
      directory: path.join(this.options.directory, "bin"),
      fileName: `paseo-whatsapp-call-${version}-${target}`,
      url: helperDownloadUrl(version, target),
      sha256: sha256[target],
      signal: this.lifetime.signal,
    });
  }

  private async stopHelper(): Promise<void> {
    const { helper } = this;
    this.helper = null;
    this.isReady = false;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.endCall({ reason: "failed", detail: "WhatsApp was disconnected" });
    if (helper) this.stopping = helper.stop();
    await this.stopping;
  }

  private onStopped(reason: string): void {
    this.endCall({ reason: "failed", detail: reason });
    if (!this.isNeeded()) return;
    this.logger.warn({ reason, retryInMs: this.restartDelayMs }, "The call program is not running");
    this.setLink({ state: "failed", error: reason });
    this.restartTimer = setTimeout(() => this.run(), this.restartDelayMs);
    this.restartDelayMs = Math.min(this.restartDelayMs * 2, MAX_RESTART_MS);
  }

  /** Why a link that ends now ended. Older trouble on a link that stayed up is not the reason. */
  private recentProblem(): string | undefined {
    const { problem } = this;
    return problem && Date.now() - problem.at < PROBLEM_MAX_AGE_MS ? problem.message : undefined;
  }

  private forgetAccount(link: PhoneLink): void {
    const wasLinked = this.linked;
    this.linked = false;
    this.setLink(link);
    if (wasLinked) this.options.onLinked(null);
  }

  private onEvent(event: HelperEvent): void {
    switch (event.type) {
      case "ready":
        this.logger.info({ version: event.version }, "The call program is ready");
        this.isReady = true;
        if (this.pairing) this.helper?.send({ type: "pair", ...this.pairing });
        return;
      case "link":
        return this.onLinkEvent(event);
      case "call":
        return this.onCallEvent(event);
      case "audio":
        if (this.call?.callId === event.callId) {
          this.call.events.audio(Buffer.from(event.pcm, "base64"));
        }
        return;
      case "error":
        this.logger.warn({ code: event.code }, "The call program reported an error");
        // Messages are sentences for the user, except about what Paseo itself sent wrong.
        if (event.callId || ["bad_command", "bad_audio"].includes(event.code)) return;
        this.problem = { message: event.message, at: Date.now() };
        if (this.link.state !== "connected") this.setLink({ ...this.link, error: event.message });
    }
  }

  private onLinkEvent(event: Extract<HelperEvent, { type: "link" }>): void {
    const isFirst = !this.hasReportedLink;
    this.hasReportedLink = true;
    switch (event.state) {
      case "connected":
        this.linked = true;
        this.pairing = null;
        this.problem = null;
        this.restartDelayMs = FIRST_RESTART_MS;
        this.setLink({ state: "connected", account: event.account ?? undefined });
        if (event.account) this.options.onLinked(event.account);
        this.dialWhenConnected();
        return;
      case "connecting":
        this.setLink({ state: "connecting", account: event.account ?? this.link.account });
        return;
      case "pairing":
        if (!this.pairing) return;
        this.setLink({
          state: "pairing",
          qr: event.qr ?? undefined,
          code: event.code ?? undefined,
          expiresAt: event.expiresAt ?? undefined,
        });
        return;
      case "logged_out":
        this.pairing = null;
        this.forgetAccount({ state: "logged_out", error: this.recentProblem() });
        void this.stopHelper();
        return;
      case "unlinked":
        if (!(isFirst && this.pairing)) this.onUnlinkedEvent();
    }
  }

  private onUnlinkedEvent(): void {
    if (this.onUnlinked) return this.onUnlinked();
    this.pairing = null;
    this.forgetAccount({
      state: this.linked ? "logged_out" : "unlinked",
      error: this.link.error ?? this.recentProblem(),
    });
    void this.stopHelper();
  }

  private dialWhenConnected(): void {
    const { call } = this;
    if (!call || call.dialed || this.link.state !== "connected") return;
    call.dialed = true;
    clearTimeout(call.timer);
    const { callId, to, ringTimeoutMs } = call;
    call.timer = setTimeout(() => {
      this.helper?.send({ type: "hangup", callId, afterQueued: false });
      this.endCall({ reason: "no_answer" });
    }, ringTimeoutMs + LOST_RING_MS);
    this.helper?.send({ type: "call", callId, to, ringTimeoutMs });
  }

  private onCallEvent(event: Extract<HelperEvent, { type: "call" }>): void {
    const { call } = this;
    if (call?.callId !== event.callId) return;
    switch (event.state) {
      case "ringing":
        return call.events.ringing();
      case "answered":
        clearTimeout(call.timer);
        return call.events.answered();
      case "ended":
        return this.endCall({
          reason: event.reason ?? "failed",
          detail: event.detail ?? undefined,
        });
    }
  }

  private endCall(hangup: PhoneHangup): void {
    const { call } = this;
    if (!call) return;
    this.call = null;
    clearTimeout(call.timer);
    call.events.ended(hangup);
  }
}
