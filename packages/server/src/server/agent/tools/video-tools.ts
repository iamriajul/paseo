import { stat } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { ensureValidJson } from "../../json-utils.js";
import type { ResolvedGatewayConfig } from "../gateway/config.js";
import { transcribeWithGateway } from "../gateway/transcription.js";
import {
  createContactSheet,
  extractSound,
  sampleTimes,
  type TimeWindow,
} from "../video/contact-sheet.js";
import { openVideoFile, type VideoFile } from "../video/video-file.js";
import { withProgress } from "./progress.js";
import type { BuiltInToolName } from "./tool-metadata.js";
import {
  PaseoToolInputError,
  type PaseoToolConfig,
  type PaseoToolExecutionContext,
  type PaseoToolResult,
} from "./types.js";

const DEFAULT_FRAMES = 9;
const MAX_FRAMES = 16;
const MAX_HEARD_SECONDS = 60;
const MAX_TRANSCRIBED_SECONDS = 600;

const inputSchema = {
  path: z
    .string()
    .trim()
    .min(1)
    .describe("MP4, MOV, WebM, MKV, AVI or GIF file. A relative path starts at your directory."),
  start: z.number().min(0).optional().describe("Seconds. Defaults to the beginning."),
  end: z.number().positive().optional().describe("Seconds. Defaults to the end of the video."),
  frames: z
    .number()
    .int()
    .min(0)
    .max(MAX_FRAMES)
    .optional()
    .describe(
      `Frames spread evenly over the window, ${DEFAULT_FRAMES} by default. Fewer frames are shown larger; 1 is best for small text, 0 for sound only.`,
    ),
  audio: z
    .boolean()
    .optional()
    .describe(
      "Include the window's sound. On by default; turn it off when only the picture matters.",
    ),
};
type ViewVideoInput = z.infer<z.ZodObject<typeof inputSchema>>;

export interface VideoToolsOptions {
  registerTool: (
    name: BuiltInToolName,
    config: PaseoToolConfig,
    handler: (
      input: ViewVideoInput,
      context: PaseoToolExecutionContext,
    ) => Promise<PaseoToolResult>,
  ) => void;
  getGateway: () => ResolvedGatewayConfig | null | undefined;
  resolveCallerCwd: () => string | undefined;
  /** Whether the caller's provider passes sound from a tool result on to its model. */
  forwardsSound: () => boolean;
  logger: Logger;
}

type ContentBlock = PaseoToolResult["content"][number];

function seconds(value: number): string {
  return `${Number(value.toFixed(2))}s`;
}

async function openInputVideo(
  input: ViewVideoInput,
  cwd: string | undefined,
  signal: AbortSignal | undefined,
): Promise<VideoFile> {
  if (!cwd && !path.isAbsolute(input.path)) {
    throw new PaseoToolInputError(`Use an absolute path for ${input.path}`);
  }
  const absolutePath = path.resolve(cwd ?? "/", input.path);
  const stats = await stat(absolutePath).catch(() => null);
  if (!stats?.isFile()) throw new PaseoToolInputError(`Video not found: ${input.path}`);
  const video = await openVideoFile(absolutePath, signal);
  if (!video) {
    throw new PaseoToolInputError(`Not an MP4, MOV, WebM, MKV, AVI or GIF video: ${input.path}`);
  }
  return video;
}

function resolveWindow(input: ViewVideoInput, video: VideoFile): TimeWindow {
  const start = input.start ?? 0;
  const end = Math.min(input.end ?? video.duration, video.duration);
  if (start >= end) {
    throw new PaseoToolInputError(
      `start must be before end, and the video is ${seconds(video.duration)} long`,
    );
  }
  return { start, end };
}

export function registerVideoTools(options: VideoToolsOptions): void {
  const describeSpeech = async (
    sound: Buffer<ArrayBuffer>,
    signal: AbortSignal | undefined,
  ): Promise<string> => {
    const gateway = options.getGateway();
    if (!gateway) return "Speech is not transcribed, because CLIProxyAPI is not set up.";
    try {
      const text = await transcribeWithGateway({ ...gateway, signal }, sound);
      return text ? `Transcribed speech: ${text}` : "No speech was transcribed.";
    } catch (error) {
      signal?.throwIfAborted();
      options.logger.warn({ err: error }, "Could not transcribe video sound");
      return `Speech could not be transcribed: ${error instanceof Error ? error.message : "unknown error"}`;
    }
  };

  const readSound = async (
    video: VideoFile,
    window: TimeWindow,
    signal: AbortSignal | undefined,
  ): Promise<ContentBlock[]> => {
    if (!video.hasAudio) return [];
    const length = window.end - window.start;
    if (length > MAX_TRANSCRIBED_SECONDS) {
      const limit = MAX_TRANSCRIBED_SECONDS / 60;
      return [
        { type: "text", text: `Sound left out: ask for ${limit} minutes or less at a time.` },
      ];
    }
    const sound = await extractSound(video, window, signal);
    const speech = await describeSpeech(sound, signal);
    if (!options.forwardsSound()) {
      return [
        { type: "text", text: `${speech}\nYou cannot hear music or other sound in this video.` },
      ];
    }
    if (length > MAX_HEARD_SECONDS) {
      return [
        {
          type: "text",
          text: `${speech}\nTo hear the sound itself, ask for ${MAX_HEARD_SECONDS} seconds or less.`,
        },
      ];
    }
    return [
      { type: "text", text: `${speech}\nThe sound itself follows.` },
      { type: "audio", data: sound.toString("base64"), mimeType: "audio/wav" },
    ];
  };

  options.registerTool(
    "view_video",
    {
      title: "View video",
      description:
        "Watch a video file: returns one image with frames in time order, each labelled with its time, plus the sound or a transcript of the speech. Start with the whole video, then call again with a shorter window or fewer frames to look closer. Changes between frames are not visible, so narrow the window before you judge motion or timing.",
      inputSchema,
      outputSchema: {
        duration: z.number(),
        width: z.number(),
        height: z.number(),
        fps: z.number(),
        hasAudio: z.boolean(),
        start: z.number(),
        end: z.number(),
        frameTimes: z.array(z.number()),
      },
    },
    (input, context) =>
      withProgress(context, async () => {
        const { signal } = context;
        const video = await openInputVideo(input, options.resolveCallerCwd(), signal);
        const window = resolveWindow(input, video);
        const frameCount = input.frames ?? DEFAULT_FRAMES;
        const frameTimes = frameCount > 0 ? sampleTimes(frameCount, window, video) : [];
        const [sheet, sound] = await Promise.all([
          frameTimes.length > 0 ? createContactSheet(video, frameTimes, signal) : null,
          input.audio === false ? [] : readSound(video, window, signal),
        ]);

        const summary = [
          `${path.basename(video.path)}: ${seconds(video.duration)}, ${video.width}x${video.height}, ${Number(video.fps.toFixed(2))} fps, ${video.hasAudio ? "with sound" : "no sound"}.`,
          `This view covers ${seconds(window.start)} to ${seconds(window.end)}.`,
        ];
        if (sheet) {
          summary.push(
            `Frames, left to right and then down: ${frameTimes.map(seconds).join(", ")}.`,
          );
        }
        return {
          content: [
            { type: "text", text: summary.join(" ") },
            ...(sheet
              ? [{ type: "image", data: sheet.toString("base64"), mimeType: "image/jpeg" }]
              : []),
            ...sound,
          ],
          structuredContent: ensureValidJson({
            duration: video.duration,
            width: video.width,
            height: video.height,
            fps: video.fps,
            hasAudio: video.hasAudio,
            start: window.start,
            end: window.end,
            frameTimes,
          }),
        };
      }),
  );
}
