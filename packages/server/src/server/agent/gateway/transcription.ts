// gateway/transcription.ts — speech to text through CLIProxyAPI's `POST /v1/audio/transcriptions`.
import { z } from "zod";
import {
  CLIPROXYAPI_STT_MODEL_ENV,
  DEFAULT_CLIPROXYAPI_STT_MODEL,
} from "../../speech/providers/cliproxyapi/config.js";
import { requestGateway, type GatewayConnection } from "./request.js";

const TRANSCRIPTION_TIMEOUT_MS = 120_000;
const TranscriptionSchema = z.object({ text: z.string() });

export async function transcribeWithGateway(
  gateway: GatewayConnection,
  wav: Uint8Array<ArrayBuffer>,
): Promise<string> {
  const form = new FormData();
  form.set("file", new Blob([wav], { type: "audio/wav" }), "audio.wav");
  form.set(
    "model",
    process.env[CLIPROXYAPI_STT_MODEL_ENV]?.trim() || DEFAULT_CLIPROXYAPI_STT_MODEL,
  );
  form.set("response_format", "json");
  const payload = await requestGateway(
    gateway,
    "/v1/audio/transcriptions",
    TRANSCRIPTION_TIMEOUT_MS,
    form,
  );
  const parsed = TranscriptionSchema.safeParse(payload);
  if (!parsed.success) throw new Error("CLIProxyAPI answered without a transcript");
  return parsed.data.text.trim();
}
