import { randomUUID } from "node:crypto";
import path from "node:path";
import type pino from "pino";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import type {
  PhoneCallRecord,
  PhoneCallsConfigPatch,
  PhoneCallsLinkMethod,
  PhoneCallsStatus,
} from "@getpaseo/protocol/messages";
import type { ResolvedGatewayConfig } from "../agent/gateway/config.js";
import { getCachedGatewayQuota } from "../agent/gateway/quota.js";
import { GPT_REALTIME_MODEL } from "../voice-live/gpt-realtime-call.js";
import type { OpenLiveCall } from "../voice-live/live-call.js";
import { LIVE_MODELS } from "../voice-live/live-voice-conversation.js";
import type { PhoneChannel } from "./channel.js";
import { PHONE_CONVERSATION_TIMINGS, type PhoneConversationTimings } from "./conversation.js";
import { startPhoneCall, type PhoneCallResult, type RunningPhoneCall } from "./phone-call.js";
import { TEST_CALL_BRIEF, type PhoneCallBrief } from "./prompts.js";
import { formatCallReport } from "./report.js";
import { findRefusal, isTimeZone, readClock, resolveTimeZone } from "./rules.js";
import { PhoneCallStore, type StoredCall } from "./store.js";
import { WhatsAppChannel } from "./whatsapp/index.js";

const SHOWN_CALLS = 20;

export interface PhoneCallsTimings extends PhoneConversationTimings {
  /** The pause after a call before the next agent's call rings. */
  betweenCallsMs: number;
}

export interface PhoneCallsConfig {
  /** Runs this program instead of downloading the published one. */
  helperPath?: string;
  timings?: Partial<PhoneCallsTimings>;
}

export interface PhoneCallReport {
  agentId: string;
  messageId: string;
  title: string;
  text: string;
}

export interface PhoneCallsOptions {
  paseoHome: string;
  config: PhoneCallsConfig | undefined;
  getGateway(): ResolvedGatewayConfig | null;
  getAgentTitle(agentId: string): Promise<string | null>;
  /** Hands the outcome to the agent's durable message queue. */
  deliver(report: PhoneCallReport): Promise<void>;
  logger: pino.Logger;
  channel?: PhoneChannel;
  models?: readonly OpenLiveCall[];
}

/** A call or a change the user's settings or the state of the line do not allow. */
export class PhoneCallRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PhoneCallRefusedError";
  }
}

function createCall(agentId: string | null, brief: PhoneCallBrief): StoredCall {
  return {
    id: randomUUID(),
    agentId,
    title: brief.title,
    background: brief.background,
    questions: brief.questions,
    requestedAt: new Date().toISOString(),
    dialedAt: null,
    answeredAt: null,
    endedAt: null,
    state: "waiting",
    outcome: null,
    detail: null,
    summary: null,
    openQuestions: [],
    transcript: [],
    reported: false,
  };
}

function toRecord(call: StoredCall): PhoneCallRecord {
  const { id, title, agentId, requestedAt, answeredAt, endedAt, state, outcome, detail } = call;
  return { id, title, agentId, requestedAt, answeredAt, endedAt, state, outcome, detail };
}

/** The Gateway's own account status, for when neither voice model said how long it is refused. */
async function findVoiceReset({ baseUrl, apiKey }: ResolvedGatewayConfig): Promise<Date | null> {
  const quota = await getCachedGatewayQuota({
    baseUrl,
    token: apiKey,
    model: GPT_REALTIME_MODEL,
    maxAgeMs: 10_000,
  });
  const times = quota.accounts.map(({ cooldownUntil }) => Date.parse(cooldownUntil ?? ""));
  // One account that is not cooling down means the cooldowns are not the reason.
  if (times.length === 0 || times.some(Number.isNaN)) return null;
  return new Date(Math.min(...times));
}

/** Lets agents ring the user, one call at a time, within the user's rules. */
export class PhoneCalls {
  private readonly logger: pino.Logger;
  private readonly store: PhoneCallStore;
  private readonly channel: PhoneChannel;
  private readonly timings: PhoneCallsTimings;
  private readonly listeners = new Set<(status: PhoneCallsStatus) => void>();
  private active: { call: StoredCall; running: RunningPhoneCall | null } | null = null;
  private nextCallAt = 0;
  private pumpTimer: ReturnType<typeof setTimeout> | null = null;
  private isStopping = false;

  constructor(private readonly options: PhoneCallsOptions) {
    const directory = path.join(options.paseoHome, "phone-calls");
    this.logger = options.logger.child({ module: "phone-calls" });
    this.timings = {
      ...PHONE_CONVERSATION_TIMINGS,
      betweenCallsMs: 60_000,
      ...options.config?.timings,
    };
    this.store = new PhoneCallStore(path.join(directory, "calls.json"), this.logger);
    this.channel =
      options.channel ??
      new WhatsAppChannel({
        directory,
        helperPath: options.config?.helperPath,
        logger: this.logger,
        onLinked: (account) => {
          this.keep(this.store.saveAccount(account));
          this.publish();
        },
      });
    this.channel.onLinkChange(() => this.publish());
  }

  async start(): Promise<void> {
    await this.store.load();
    this.channel.allowNumber(this.store.settings.ownerNumber);
    if (this.store.account && this.supported) this.channel.connect();
    // A call cut off by a restart still owes its agent an answer.
    for (const call of this.store.calls) {
      if (call.state !== "ended") await this.finish(call, { outcome: "interrupted" });
      else if (!call.reported) await this.report(call);
    }
  }

  async stop(): Promise<void> {
    this.isStopping = true;
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    this.active?.running?.stop();
    await this.active?.running?.result;
    await this.channel.close();
    await this.store.flush();
  }

  get supported(): boolean {
    return this.channel.supported;
  }

  getStatus(): PhoneCallsStatus {
    const { settings } = this.store;
    return {
      supported: this.supported,
      voiceReady: this.options.getGateway() !== null,
      enabled: settings.enabled,
      link: this.channel.getLink(),
      ownerNumber: settings.ownerNumber,
      allowedAgentIds: settings.allowedAgentIds,
      quietHours: settings.quietHours,
      timeZone: resolveTimeZone(settings),
      dailyLimit: settings.dailyLimit,
      callsToday: this.countCallsToday(),
      ringSeconds: settings.ringSeconds,
      recent: this.store.calls.slice(-SHOWN_CALLS).toReversed().map(toRecord),
    };
  }

  subscribe(listener: (status: PhoneCallsStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async configure(patch: PhoneCallsConfigPatch): Promise<void> {
    if (patch.timeZone !== undefined && !isTimeZone(patch.timeZone)) {
      throw new PhoneCallRefusedError(`Unknown time zone: ${patch.timeZone}`);
    }
    if (patch.ownerNumber !== undefined) {
      if (this.active) throw new PhoneCallRefusedError("Wait until the call is over.");
      if (patch.ownerNumber && patch.ownerNumber === this.channel.getLink().account) {
        throw new PhoneCallRefusedError(
          "That is the linked number. Enter the number you want to be called on.",
        );
      }
      this.channel.allowNumber(patch.ownerNumber);
    }
    await this.store.saveSettings({
      ...patch,
      ...(patch.allowedAgentIds ? { allowedAgentIds: [...new Set(patch.allowedAgentIds)] } : {}),
    });
    this.publish();
  }

  startLink(method: PhoneCallsLinkMethod): void {
    if (!this.supported) {
      throw new PhoneCallRefusedError("Calls do not work on this kind of computer yet.");
    }
    if (this.channel.getLink().state === "connected") {
      throw new PhoneCallRefusedError("A number is linked already. Unlink it first.");
    }
    this.channel.startLink(method);
  }

  cancelLink(): void {
    this.channel.cancelLink();
  }

  async unlink(): Promise<void> {
    if (this.active) throw new PhoneCallRefusedError("Wait until the call is over.");
    await this.channel.unlink();
  }

  /** Rings the user because they asked for it, so the rules for agents do not apply. */
  async testCall(): Promise<string> {
    this.assertCanRing();
    if (this.active) throw new PhoneCallRefusedError("A call is running already.");
    const call = createCall(null, TEST_CALL_BRIEF);
    await this.store.addCall(call);
    this.runCall(call);
    return call.id;
  }

  /** Queues an agent's call and returns its id. The outcome reaches the agent as a message. */
  async requestCall(agentId: string, brief: PhoneCallBrief): Promise<string> {
    const refusal = this.findRefusal(agentId);
    if (refusal) throw new PhoneCallRefusedError(refusal);
    this.assertCanRing();
    if (this.store.calls.some((call) => call.agentId === agentId && call.state !== "ended")) {
      throw new PhoneCallRefusedError(
        "Your last call is not over yet. Wait for its outcome, which arrives as a message.",
      );
    }
    const call = createCall(agentId, brief);
    await this.store.addCall(call);
    this.publish();
    this.pump();
    return call.id;
  }

  private assertCanRing(): void {
    const { state } = this.channel.getLink();
    if (!this.supported) {
      throw new PhoneCallRefusedError("Phone calls do not work on this kind of computer yet.");
    }
    if (!this.store.settings.ownerNumber) {
      throw new PhoneCallRefusedError("The user has not entered the number to call.");
    }
    if (!this.store.account) {
      throw new PhoneCallRefusedError("No WhatsApp number is linked to call from.");
    }
    if (state === "failed") {
      throw new PhoneCallRefusedError("WhatsApp is not connected right now.");
    }
    if (!this.options.getGateway()) {
      throw new PhoneCallRefusedError(
        "This host has no voice for calls, because CLIProxyAPI is not set up.",
      );
    }
  }

  private findRefusal(agentId: string): string | null {
    return findRefusal(this.store.settings, {
      agentId,
      callsToday: this.countCallsToday(),
      now: new Date(),
    });
  }

  /**
   * Agents' calls since midnight for the user. One that could not be made did not bother them, so
   * it does not count.
   */
  private countCallsToday(): number {
    const timeZone = resolveTimeZone(this.store.settings);
    const today = readClock(new Date(), timeZone).day;
    return this.store.calls.filter(
      ({ agentId, answeredAt, dialedAt, outcome }) =>
        agentId &&
        dialedAt &&
        (answeredAt || outcome !== "failed") &&
        readClock(new Date(dialedAt), timeZone).day === today,
    ).length;
  }

  /** Rings for the agent that has waited longest, once the line is free. */
  private pump(): void {
    if (this.pumpTimer) clearTimeout(this.pumpTimer);
    this.pumpTimer = null;
    if (this.active || this.isStopping) return;
    const call = this.store.calls.find(({ state }) => state === "waiting");
    if (!call?.agentId) return;
    const waitMs = this.nextCallAt - Date.now();
    if (waitMs > 0) {
      this.pumpTimer = setTimeout(() => this.pump(), waitMs);
      return;
    }
    const refusal = this.findRefusal(call.agentId);
    if (refusal) {
      this.keep(
        this.finish(call, { outcome: "not_allowed", detail: refusal }).finally(() => this.pump()),
      );
      return;
    }
    this.runCall(call);
  }

  private runCall(call: StoredCall): void {
    this.active = { call, running: null };
    this.update(call, { state: "dialing", dialedAt: new Date().toISOString() });
    this.keep(this.runToEnd(call));
  }

  private async runToEnd(call: StoredCall): Promise<void> {
    let result: PhoneCallResult;
    try {
      result = await this.ring(call);
    } catch (error) {
      this.logger.error({ err: error }, "A phone call broke");
      result = { outcome: "failed", detail: getErrorMessage(error) };
    }
    // The call stays open in the file, and the next start tells the agent.
    if (this.isStopping) return;
    this.active = null;
    if (call.agentId) this.nextCallAt = Date.now() + this.timings.betweenCallsMs;
    await this.finish(call, result);
    this.pump();
  }

  private async ring(call: StoredCall): Promise<PhoneCallResult> {
    const { agentId, id, title, background, questions } = call;
    const agentTitle = agentId ? await this.options.getAgentTitle(agentId) : null;
    const gateway = this.options.getGateway();
    const to = this.store.settings.ownerNumber;
    if (this.isStopping) return { outcome: "interrupted" };
    if (!gateway || !to) return { outcome: "failed", detail: "Calls are not set up any more" };
    const running = startPhoneCall({
      callId: id,
      brief: { title, background, questions },
      agentTitle,
      to,
      ringTimeoutMs: this.store.settings.ringSeconds * 1000,
      channel: this.channel,
      gateway,
      timeZone: resolveTimeZone(this.store.settings),
      findVoiceReset: () => findVoiceReset(gateway),
      models: this.options.models ?? LIVE_MODELS,
      timings: this.timings,
      logger: this.logger.child({ callId: id }),
      onRinging: () => this.update(call, { state: "ringing" }),
      onAnswered: () =>
        this.update(call, { state: "talking", answeredAt: new Date().toISOString() }),
      onSaid: (turn) => this.update(call, { transcript: [...call.transcript, turn] }),
      onOpenQuestion: (text) => this.update(call, { openQuestions: [...call.openQuestions, text] }),
    });
    this.active = { call, running };
    return running.result;
  }

  private async finish(call: StoredCall, result: PhoneCallResult): Promise<void> {
    this.logger.info({ callId: call.id, outcome: result.outcome }, "Phone call over");
    await this.store.saveCall(call, {
      state: "ended",
      endedAt: new Date().toISOString(),
      outcome: result.outcome,
      detail: result.detail ?? null,
      summary: result.summary || null,
    });
    this.publish();
    await this.report(call);
  }

  private async report(call: StoredCall): Promise<void> {
    if (call.agentId) {
      try {
        await this.options.deliver({
          agentId: call.agentId,
          messageId: `phone-call-${call.id}`,
          title: call.title,
          text: formatCallReport(call),
        });
      } catch (error) {
        // The agent was deleted, or its queue is full. Trying again would not help either.
        this.logger.warn({ err: error, callId: call.id }, "An agent could not be told of its call");
      }
    }
    await this.store.saveCall(call, { reported: true });
  }

  private update(call: StoredCall, patch: Partial<StoredCall>): void {
    this.keep(this.store.saveCall(call, patch));
    if (patch.state) this.publish();
  }

  private publish(): void {
    const status = this.getStatus();
    for (const listener of this.listeners) listener(status);
  }

  /** Lets work run on, and logs it when it fails. */
  private keep(work: Promise<unknown>): void {
    work.catch((error: unknown) => this.logger.error({ err: error }, "A phone call step failed"));
  }
}
