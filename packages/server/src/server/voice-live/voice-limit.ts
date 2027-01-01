import { z } from "zod";
import { LiveVoiceLimitError } from "./live-call.js";

const LimitBodySchema = z.object({
  error: z
    .object({
      type: z.string().optional(),
      resets_at: z.number().optional(),
      resets_in_seconds: z.number().optional(),
      /** CLIProxyAPI's own refusal, while the account behind it is cooling down. */
      reset_seconds: z.number().optional(),
    })
    .optional()
    .catch(undefined),
  voice_limit_message: z.object({ description: z.string().optional() }).optional(),
});

function readRetryAfter(value: string | null | undefined): Date | null {
  const text = value?.trim();
  if (!text) return null;
  const date = /^\d+$/.test(text) ? new Date(Date.now() + Number(text) * 1000) : new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Reads a refused voice call as a used-up allowance, or returns null when it is something else. */
export function toVoiceLimitError(response: {
  status: number | undefined;
  body: string;
  retryAfter: string | null | undefined;
}): LiveVoiceLimitError | null {
  let payload: unknown;
  try {
    payload = JSON.parse(response.body);
  } catch {
    payload = null;
  }
  const parsed = LimitBodySchema.safeParse(payload);
  const limit = parsed.success ? parsed.data : undefined;
  if (response.status !== 429 && limit?.error?.type !== "usage_limit_reached") return null;
  const seconds = limit?.error?.resets_in_seconds ?? limit?.error?.reset_seconds;
  let resetsAt = readRetryAfter(response.retryAfter);
  if (limit?.error?.resets_at) resetsAt = new Date(limit.error.resets_at * 1000);
  else if (seconds) resetsAt = new Date(Date.now() + seconds * 1000);
  return new LiveVoiceLimitError(
    limit?.voice_limit_message?.description || "ChatGPT live voice is used up for now",
    resetsAt,
  );
}
