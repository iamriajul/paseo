// gateway/transcription.ts — speech to text through CLIProxyAPI's `POST /v1/audio/transcriptions`.
import { z } from "zod";
import {
  CLIPROXYAPI_STT_MODEL_ENV,
  DEFAULT_CLIPROXYAPI_STT_MODEL,
} from "../../speech/providers/cliproxyapi/config.js";
import { requestGateway, type GatewayConnection } from "./request.js";

const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const TranscriptionSegmentSchema = z.object({
  start: z.coerce.number().finite(),
  end: z.coerce.number().finite(),
  text: z.string(),
});
const TranscriptionSchema = z.object({
  text: z.string(),
  segments: z.array(TranscriptionSegmentSchema).optional(),
});

export interface TranscribeWithGatewayOptions {
  language?: string;
  fileName?: string;
  mimeType?: string;
}

export interface GatewayTranscriptSegment {
  startSeconds: number;
  endSeconds: number;
  text: string;
}

export interface GatewayTranscriptionResult {
  text: string;
  segments?: GatewayTranscriptSegment[];
}

export async function transcribeAudioWithGateway(
  gateway: GatewayConnection,
  audio: Uint8Array<ArrayBuffer>,
  options?: TranscribeWithGatewayOptions,
): Promise<GatewayTranscriptionResult> {
  const form = new FormData();
  form.set(
    "file",
    new Blob([audio], { type: options?.mimeType ?? "audio/wav" }),
    options?.fileName ?? "audio.wav",
  );
  form.set(
    "model",
    process.env[CLIPROXYAPI_STT_MODEL_ENV]?.trim() || DEFAULT_CLIPROXYAPI_STT_MODEL,
  );
  form.set("response_format", "json");
  if (options?.language) {
    form.set("language", options.language);
  }
  const payload = await requestGateway(
    gateway,
    "/v1/audio/transcriptions",
    TRANSCRIPTION_TIMEOUT_MS,
    form,
  );
  const parsed = TranscriptionSchema.safeParse(payload);
  if (!parsed.success) throw new Error("CLIProxyAPI answered without a transcript");
  const segments = parsed.data.segments
    ?.map((segment) => ({
      startSeconds: segment.start,
      endSeconds: segment.end,
      text: segment.text.trim(),
    }))
    .filter((segment) => segment.text.length > 0);
  return {
    text: parsed.data.text.trim(),
    ...(segments && segments.length > 0 ? { segments } : {}),
  };
}

export async function transcribeWithGateway(
  gateway: GatewayConnection,
  wav: Uint8Array<ArrayBuffer>,
  options?: TranscribeWithGatewayOptions,
): Promise<string> {
  return (await transcribeAudioWithGateway(gateway, wav, options)).text;
}
