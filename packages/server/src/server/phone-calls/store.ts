import { readFile } from "node:fs/promises";
import type pino from "pino";
import { z } from "zod";
import { PHONE_CALL_OUTCOMES } from "@getpaseo/protocol/messages";
import { writePrivateFileAtomic } from "../private-files.js";
import type { PhoneCallSettings } from "./rules.js";

const MAX_KEPT_CALLS = 50;

const SettingsSchema = z.object({
  enabled: z.boolean(),
  ownerNumber: z.string().nullable(),
  allowedAgentIds: z.array(z.string()),
  quietHours: z.object({ enabled: z.boolean(), start: z.string(), end: z.string() }),
  timeZone: z.string().nullable(),
  dailyLimit: z.number(),
  ringSeconds: z.number(),
}) satisfies z.ZodType<PhoneCallSettings>;

const StoredCallSchema = z.object({
  id: z.string(),
  /** Null for the user's own test call. */
  agentId: z.string().nullable(),
  title: z.string(),
  background: z.string(),
  questions: z.array(
    z.object({
      question: z.string(),
      options: z.array(z.object({ label: z.string(), detail: z.string().optional() })).optional(),
      recommendation: z.string().optional(),
    }),
  ),
  requestedAt: z.string(),
  dialedAt: z.string().nullable(),
  /** Whether the phone rang, which is what the daily limit counts. */
  rang: z.boolean(),
  answeredAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  state: z.enum(["waiting", "dialing", "ringing", "talking", "ended"]),
  outcome: z.enum(PHONE_CALL_OUTCOMES).nullable(),
  detail: z.string().nullable(),
  /** The voice model's account of the decisions. */
  summary: z.string().nullable(),
  openQuestions: z.array(z.string()),
  transcript: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string() })),
  /** Whether the agent has been sent the outcome. */
  reported: z.boolean(),
});
export type StoredCall = z.infer<typeof StoredCallSchema>;

const PhoneCallsFileSchema = z.object({
  settings: SettingsSchema,
  /** The linked number, so the daemon knows to connect it when it starts. */
  account: z.string().nullable(),
  calls: z.array(StoredCallSchema),
});
type PhoneCallsFile = z.infer<typeof PhoneCallsFileSchema>;

function createDefaults(): PhoneCallsFile {
  return {
    settings: {
      enabled: false,
      ownerNumber: null,
      allowedAgentIds: [],
      quietHours: { enabled: true, start: "22:00", end: "08:00" },
      timeZone: null,
      dailyLimit: 5,
      ringSeconds: 45,
    },
    account: null,
    calls: [],
  };
}

/** Settings and recent calls in one file, which only this user can read. */
export class PhoneCallStore {
  private data = createDefaults();
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private readonly file: string,
    private readonly logger: pino.Logger,
  ) {}

  async load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    try {
      this.data = PhoneCallsFileSchema.parse(JSON.parse(text));
    } catch (error) {
      // Calls stay off until the user sets them up again.
      this.logger.error({ err: error }, "The saved phone call settings could not be read");
    }
  }

  get settings(): PhoneCallSettings {
    return this.data.settings;
  }

  get account(): string | null {
    return this.data.account;
  }

  /** Oldest first. */
  get calls(): readonly StoredCall[] {
    return this.data.calls;
  }

  saveSettings(patch: Partial<PhoneCallSettings>): Promise<void> {
    this.data.settings = { ...this.data.settings, ...patch };
    return this.save();
  }

  saveAccount(account: string | null): Promise<void> {
    this.data.account = account;
    return this.save();
  }

  addCall(call: StoredCall): Promise<void> {
    this.data.calls = [...this.data.calls, call].slice(-MAX_KEPT_CALLS);
    return this.save();
  }

  saveCall(call: StoredCall, patch: Partial<StoredCall>): Promise<void> {
    Object.assign(call, patch);
    return this.save();
  }

  /** Writes one after the other; a write that waits takes the newest state with it. */
  private save(): Promise<void> {
    const saved = this.saving.then(() =>
      writePrivateFileAtomic(this.file, `${JSON.stringify(this.data, null, 2)}\n`),
    );
    this.saving = saved.catch((error: unknown) => {
      this.logger.error({ err: error }, "Saving the phone calls failed");
    });
    return saved;
  }

  async flush(): Promise<void> {
    await this.saving;
  }
}
