// audio-tools.ts — host audio transcription MCP tool backed by ffmpeg and CLIProxyAPI.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { ensureValidJson } from "../../json-utils.js";
import type { GatewayConnection } from "../gateway/request.js";
import { transcribeAudioWithGateway } from "../gateway/transcription.js";
import { openAudioFile, type AudioFile } from "../video/video-file.js";
import { extractSound } from "../video/video-media.js";
import { withProgress } from "./progress.js";
import type { BuiltInToolName } from "./tool-metadata.js";
import {
  PaseoToolInputError,
  type PaseoToolConfig,
  type PaseoToolExecutionContext,
  type PaseoToolResult,
} from "./types.js";
import { DEFAULT_WINDOW_SECONDS } from "./video-tools.js";

/** Matches the upload ceiling shared across Paseo host media tools and fits under Gateway's 25 MiB cap. */
const DEFAULT_MAX_CHUNK_BYTES = 20 * 1024 * 1024;
/** `extractSound` produces 24 kHz 16-bit mono PCM (48,000 bytes per second plus a 44-byte WAV header). */
const WAV_BYTES_PER_SECOND = 48_000;
const MIN_BISECT_SECONDS = 0.25;

const inputSchema = {
  path: z
    .string()
    .trim()
    .min(1)
    .describe(
      "Audio or video file path (.opus, .ogg, .m4a, .mp3, .wav, .aac, .flac, .webm, .amr, .mp4, .mov, .mkv, .avi). A relative path starts at your directory.",
    ),
  language: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Optional ISO 639-1 or BCP 47 language code hint (for example "en" or "es").'),
};

const InputSchema = z.object(inputSchema);

export interface AudioToolsOptions {
  registerTool: (
    name: BuiltInToolName,
    config: PaseoToolConfig,
    handler: (
      input: z.infer<typeof InputSchema>,
      context: PaseoToolExecutionContext,
    ) => Promise<PaseoToolResult>,
  ) => void;
  getGateway: () => GatewayConnection | null | undefined;
  resolveCallerCwd: () => string | undefined;
  logger: Logger;
  limits?: {
    maxChunkSeconds?: number;
    maxChunkBytes?: number;
  };
}

interface TranscriptSegment {
  start_seconds: number;
  end_seconds: number;
  text: string;
}

function roundSeconds(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

function formatSeconds(seconds: number): string {
  return `${roundSeconds(seconds).toFixed(3)}s`;
}

function resolveAudioPath(rawPath: string, callerCwd: string | undefined): string {
  const base = callerCwd?.trim() ? callerCwd : process.cwd();
  return path.resolve(base, rawPath);
}

/**
 * Formats CLIProxyAPI / OpenAI STT endpoints accept without a conversion pass when the
 * audio file has no video track and fits within both the chunk duration and byte limits.
 */
function resolveDirectUploadFormat(
  audio: AudioFile,
  byteLength: number,
  maxChunkSeconds: number,
  maxChunkBytes: number,
): { fileName: string; mimeType: string } | null {
  if (audio.hasVideo || audio.duration > maxChunkSeconds || byteLength > maxChunkBytes) {
    return null;
  }
  if (audio.demuxer === "wav") return { fileName: "audio.wav", mimeType: "audio/wav" };
  if (audio.demuxer === "mp3") return { fileName: "audio.mp3", mimeType: "audio/mpeg" };
  if (audio.demuxer === "mov" && ["aac", "alac", "mp3"].includes(audio.audioCodec ?? "")) {
    return { fileName: "audio.m4a", mimeType: "audio/mp4" };
  }
  if (audio.demuxer === "matroska" && audio.formatName.split(",").includes("webm")) {
    return { fileName: "audio.webm", mimeType: "audio/webm" };
  }
  return null;
}

async function transcribeChunk(params: {
  audio: AudioFile;
  start: number;
  end: number;
  maxChunkBytes: number;
  language: string | undefined;
  gateway: GatewayConnection;
  context: PaseoToolExecutionContext;
}): Promise<TranscriptSegment[]> {
  const { audio, start, end, maxChunkBytes, language, gateway, context } = params;
  const wav = await extractSound(audio, { start, end }, context.signal);
  if (wav.byteLength > maxChunkBytes && end - start > MIN_BISECT_SECONDS) {
    const mid = start + (end - start) / 2;
    const left = await transcribeChunk({ ...params, start, end: mid });
    const right = await transcribeChunk({ ...params, start: mid, end });
    return [...left, ...right];
  }
  if (wav.byteLength > maxChunkBytes) {
    throw new PaseoToolInputError(
      `Extracted audio chunk exceeds max upload limit of ${maxChunkBytes} bytes`,
    );
  }
  const response = await transcribeAudioWithGateway(gateway, wav, {
    language,
    fileName: "audio.wav",
    mimeType: "audio/wav",
  });
  context.notifyProgress?.();

  if (response.segments && response.segments.length > 0) {
    return response.segments.map((segment) => ({
      start_seconds: roundSeconds(start + segment.startSeconds),
      end_seconds: roundSeconds(start + segment.endSeconds),
      text: segment.text,
    }));
  }
  if (!response.text) {
    return [];
  }
  return [
    {
      start_seconds: roundSeconds(start),
      end_seconds: roundSeconds(end),
      text: response.text,
    },
  ];
}

/** Registers `transcribe_audio`, backed by `ffmpeg` and CLIProxyAPI audio transcription. */
export function registerAudioTools(options: AudioToolsOptions): void {
  const maxChunkSeconds = options.limits?.maxChunkSeconds ?? DEFAULT_WINDOW_SECONDS;
  const maxChunkBytes = options.limits?.maxChunkBytes ?? DEFAULT_MAX_CHUNK_BYTES;

  options.registerTool(
    "transcribe_audio",
    {
      title: "Transcribe audio",
      description:
        "Transcribe an audio file (including WhatsApp .opus/.ogg voice notes, .m4a, .mp3, .wav, .aac, .flac, .webm, .amr) or the sound track of a video file into timestamped text.",
      inputSchema,
      outputSchema: {
        duration_seconds: z.number(),
        segments: z.array(
          z.object({
            start_seconds: z.number(),
            end_seconds: z.number(),
            text: z.string(),
          }),
        ),
        text: z.string(),
      },
    },
    async (input, context) => {
      const config = options.getGateway();
      if (!config) {
        throw new PaseoToolInputError("CLIProxyAPI is not set up on this host");
      }
      const gateway: GatewayConnection = { ...config, signal: context.signal };
      const resolvedPath = resolveAudioPath(input.path, options.resolveCallerCwd());
      const fileStats = await stat(resolvedPath).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
          throw new PaseoToolInputError(`Audio not found: ${resolvedPath}`);
        }
        throw error;
      });
      if (!fileStats.isFile()) {
        throw new PaseoToolInputError(`Audio not found: ${resolvedPath}`);
      }

      const audio = await openAudioFile(resolvedPath, context.signal);
      if (!audio) {
        throw new PaseoToolInputError(
          `Unsupported audio file or missing audio track: ${resolvedPath}`,
        );
      }
      if (!Number.isFinite(audio.duration) || audio.duration <= 0) {
        throw new PaseoToolInputError(`Audio has no playable duration: ${resolvedPath}`);
      }

      const directUpload = resolveDirectUploadFormat(
        audio,
        fileStats.size,
        maxChunkSeconds,
        maxChunkBytes,
      );

      const segments = await withProgress(context, async () => {
        if (directUpload) {
          const bytes = await readFile(resolvedPath);
          const response = await transcribeAudioWithGateway(gateway, bytes, {
            language: input.language,
            fileName: directUpload.fileName,
            mimeType: directUpload.mimeType,
          });
          context.notifyProgress?.();
          if (response.segments && response.segments.length > 0) {
            return response.segments.map((segment) => ({
              start_seconds: roundSeconds(segment.startSeconds),
              end_seconds: roundSeconds(segment.endSeconds),
              text: segment.text,
            }));
          }
          return response.text
            ? [
                {
                  start_seconds: 0,
                  end_seconds: roundSeconds(audio.duration),
                  text: response.text,
                },
              ]
            : [];
        }

        const safeWavSeconds = Math.max(
          MIN_BISECT_SECONDS,
          Math.min(maxChunkSeconds, Math.floor((maxChunkBytes - 256) / WAV_BYTES_PER_SECOND)),
        );
        const allSegments: TranscriptSegment[] = [];
        for (let start = 0; start < audio.duration; start += safeWavSeconds) {
          if (start > 0 && audio.duration - start < 0.1) break;
          const end = Math.min(audio.duration, start + safeWavSeconds);
          const chunkSegments = await transcribeChunk({
            audio,
            start,
            end,
            maxChunkBytes,
            language: input.language,
            gateway,
            context,
          });
          allSegments.push(...chunkSegments);
        }
        return allSegments;
      });

      const durationSeconds = roundSeconds(audio.duration);
      const formattedLines = segments.map(
        (segment) => `[${formatSeconds(segment.start_seconds)}] ${segment.text}`,
      );
      const transcriptText = formattedLines.length > 0 ? formattedLines.join("\n") : "";
      const summaryHeader = `Duration: ${formatSeconds(durationSeconds)} (${segments.length} ${segments.length === 1 ? "segment" : "segments"}).`;
      const displayBody = transcriptText || "No speech detected.";

      return {
        content: [
          {
            type: "text",
            text: `${summaryHeader}\n\n${displayBody}`,
          },
        ],
        structuredContent: ensureValidJson({
          duration_seconds: durationSeconds,
          segments,
          text: transcriptText,
        }),
      };
    },
  );
}
