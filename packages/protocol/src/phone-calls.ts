import { z } from "zod";

/** An international number: `+`, the country code, then the rest, digits only. */
export const PHONE_NUMBER_PATTERN = /^\+[1-9]\d{6,14}$/;
export const CLOCK_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
export const PHONE_CALL_RING_SECONDS = [20, 30, 45, 60] as const;
export const PHONE_CALL_MAX_DAILY_LIMIT = 50;

/**
 * States travel as plain strings, so a daemon can add one without breaking an older app. An app
 * shows a state it does not know as "unknown".
 */
export const PHONE_LINK_STATES = [
  /** No number is linked. */
  "unlinked",
  /** The call program is being downloaded or started. */
  "starting",
  /** A QR code or a code to type is waiting for the user. */
  "pairing",
  "connecting",
  "connected",
  /** WhatsApp ended the link. The user has to link again. */
  "logged_out",
  "failed",
] as const;
export type PhoneLinkState = (typeof PHONE_LINK_STATES)[number];

export const PHONE_CALL_OUTCOMES = [
  /** Every question was settled and the voice said goodbye. */
  "completed",
  /** They talked, but the call ended before everything was settled. */
  "ended_early",
  /** They talked and the call ended. Whether everything was settled could not be found out. */
  "ended",
  /** The user asked to be called at another time. */
  "call_later",
  /** The call was picked up and nobody spoke, or a machine did. */
  "nobody_spoke",
  "declined",
  "busy",
  "no_answer",
  "failed",
  /** Quiet hours, the daily limit or the list of agents refused it when its turn came. */
  "not_allowed",
  /** Paseo stopped while the call was waiting or running. */
  "interrupted",
] as const;
export type PhoneCallOutcome = (typeof PHONE_CALL_OUTCOMES)[number];

export const PhoneLinkStatusSchema = z.object({
  state: z.string(),
  /** What to draw as a QR code while pairing. */
  qr: z.string().optional(),
  /** What to type into WhatsApp while pairing. */
  code: z.string().optional(),
  expiresAt: z.number().optional(),
  /** The linked number. */
  account: z.string().optional(),
  error: z.string().optional(),
});

export const PhoneCallQuietHoursSchema = z.object({
  enabled: z.boolean(),
  /** `HH:MM` in the user's time zone. An end before the start is on the next day. */
  start: z.string(),
  end: z.string(),
});

export const PhoneCallRecordSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Null for the user's own test call. */
  agentId: z.string().nullable(),
  requestedAt: z.string(),
  answeredAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  /** `waiting`, `dialing`, `ringing`, `talking` or `ended`. */
  state: z.string(),
  /** One of `PHONE_CALL_OUTCOMES` once the call ended. */
  outcome: z.string().nullable(),
  detail: z.string().nullable(),
});

export const PhoneCallsStatusSchema = z.object({
  /** False where the call program does not run, such as macOS and Windows. */
  supported: z.boolean(),
  /** Whether this host has a voice for calls: CLIProxyAPI is set up. */
  voiceReady: z.boolean(),
  enabled: z.boolean(),
  link: PhoneLinkStatusSchema,
  /** The only number Paseo ever calls. */
  ownerNumber: z.string().nullable(),
  allowedAgentIds: z.array(z.string()),
  quietHours: PhoneCallQuietHoursSchema,
  timeZone: z.string(),
  dailyLimit: z.number(),
  callsToday: z.number(),
  ringSeconds: z.number(),
  /** The latest calls, newest first, including a running one. */
  recent: z.array(PhoneCallRecordSchema),
});

export const PhoneCallsGetStatusRequestSchema = z.object({
  type: z.literal("phone_calls.get_status.request"),
  requestId: z.string(),
  observe: z.boolean().optional(),
});

export const PhoneCallsGetStatusResponseSchema = z.object({
  type: z.literal("phone_calls.get_status.response"),
  payload: z.object({
    requestId: z.string(),
    status: PhoneCallsStatusSchema,
    subscriptionId: z.string().optional(),
  }),
});

export const PhoneCallsStatusChangedSchema = z.object({
  type: z.literal("phone_calls.status.changed"),
  payload: z.object({ subscriptionId: z.string(), status: PhoneCallsStatusSchema }),
});

/** Changes only the fields it carries. */
export const PhoneCallsConfigureRequestSchema = z.object({
  type: z.literal("phone_calls.configure.request"),
  requestId: z.string(),
  enabled: z.boolean().optional(),
  ownerNumber: z.string().regex(PHONE_NUMBER_PATTERN).nullable().optional(),
  allowedAgentIds: z.array(z.string().min(1).max(256)).max(200).optional(),
  quietHours: z
    .object({
      enabled: z.boolean(),
      start: z.string().regex(CLOCK_TIME_PATTERN),
      end: z.string().regex(CLOCK_TIME_PATTERN),
    })
    .optional(),
  timeZone: z.string().min(1).max(100).optional(),
  dailyLimit: z.number().int().min(1).max(PHONE_CALL_MAX_DAILY_LIMIT).optional(),
  ringSeconds: z.number().int().min(10).max(120).optional(),
});

export const PhoneCallsConfigureResponseSchema = z.object({
  type: z.literal("phone_calls.configure.response"),
  payload: z.object({ requestId: z.string(), status: PhoneCallsStatusSchema }),
});

export const PhoneCallsLinkStartRequestSchema = z.object({
  type: z.literal("phone_calls.link.start.request"),
  requestId: z.string(),
  method: z.enum(["qr", "code"]),
  /** The spare number being linked. Needed for a code. */
  phone: z.string().regex(PHONE_NUMBER_PATTERN).optional(),
});

export const PhoneCallsLinkStartResponseSchema = z.object({
  type: z.literal("phone_calls.link.start.response"),
  payload: z.object({ requestId: z.string(), status: PhoneCallsStatusSchema }),
});

export const PhoneCallsLinkCancelRequestSchema = z.object({
  type: z.literal("phone_calls.link.cancel.request"),
  requestId: z.string(),
});

export const PhoneCallsLinkCancelResponseSchema = z.object({
  type: z.literal("phone_calls.link.cancel.response"),
  payload: z.object({ requestId: z.string(), status: PhoneCallsStatusSchema }),
});

export const PhoneCallsUnlinkRequestSchema = z.object({
  type: z.literal("phone_calls.unlink.request"),
  requestId: z.string(),
});

export const PhoneCallsUnlinkResponseSchema = z.object({
  type: z.literal("phone_calls.unlink.response"),
  payload: z.object({ requestId: z.string(), status: PhoneCallsStatusSchema }),
});

/** Rings the user now, so they can try it. Quiet hours and the daily limit do not apply. */
export const PhoneCallsTestRequestSchema = z.object({
  type: z.literal("phone_calls.test.request"),
  requestId: z.string(),
});

export const PhoneCallsTestResponseSchema = z.object({
  type: z.literal("phone_calls.test.response"),
  payload: z.object({ requestId: z.string(), callId: z.string() }),
});

export type PhoneLinkStatus = z.infer<typeof PhoneLinkStatusSchema>;
export type PhoneCallQuietHours = z.infer<typeof PhoneCallQuietHoursSchema>;
export type PhoneCallRecord = z.infer<typeof PhoneCallRecordSchema>;
export type PhoneCallsStatus = z.infer<typeof PhoneCallsStatusSchema>;
export type PhoneCallsConfigPatch = Omit<
  z.infer<typeof PhoneCallsConfigureRequestSchema>,
  "type" | "requestId"
>;
export type PhoneCallsLinkMethod = { method: "qr" } | { method: "code"; phone: string };
