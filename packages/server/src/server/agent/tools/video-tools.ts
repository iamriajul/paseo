import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { ensureValidJson } from "../../json-utils.js";
import type { ResolvedGatewayConfig } from "../gateway/config.js";
import { transcribeWithGateway } from "../gateway/transcription.js";
import { createContactSheet } from "../video/contact-sheet.js";
import { openVideoFile, readFrameTimes, type VideoFile } from "../video/video-file.js";
import { extractFrames, extractSound, withVideoDirectory } from "../video/video-media.js";
import {
  findShownFrames,
  planPage,
  resolveFrameSize,
  type PagePart,
  type Resolution,
  type ShownFrame,
  type TimeWindow,
  type VideoPage,
} from "../video/video-page.js";
import { withProgress } from "./progress.js";
import type { BuiltInToolName } from "./tool-metadata.js";
import {
  PaseoToolInputError,
  type PaseoToolConfig,
  type PaseoToolExecutionContext,
  type PaseoToolResult,
} from "./types.js";

export const DEFAULT_WINDOW_SECONDS = 600;
const HEARD_PIECES_PER_PAGE = 6;
const TRANSCRIBED_PIECES_PER_PAGE = 60;

const dimension = z.number().int().min(16).max(2048);
const inputSchema = {
  path: z
    .string()
    .trim()
    .min(1)
    .describe("MP4, MOV, WebM, MKV, AVI or GIF file. A relative path starts at your directory."),
  start: z.number().min(0).optional().describe("Inclusive start in seconds. Defaults to 0."),
  end: z
    .number()
    .positive()
    .optional()
    .describe("Exclusive end in seconds. Defaults to up to ten minutes after start."),
  fps: z.number().positive().max(60).optional().describe("Frames per second. Defaults to 1."),
  modalities: z
    .array(z.enum(["frames", "audio", "transcript"]))
    .max(3)
    .optional()
    .describe(
      "Defaults to frames with the sound, or with a transcript when your provider cannot pass sound to you. An empty list returns metadata only.",
    ),
  resolution: z
    .union([dimension, z.object({ width: dimension, height: dimension })])
    .optional()
    .describe(
      "Longest short side in pixels, or an exact size. Defaults to 360. Frames that come as one sheet use the space available instead.",
    ),
  cursor: z
    .string()
    .max(96)
    .optional()
    .describe("next_cursor from the previous page. Keep every other argument the same."),
};
type ViewVideoInput = z.infer<z.ZodObject<typeof inputSchema>>;
type ContentBlock = PaseoToolResult["content"][number];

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
  /**
   * Whether the caller's provider passes separate frames and sound on to its model and keeps them
   * out of the chat. Others get one sheet of frames and a transcript.
   */
  forwardsMedia: () => boolean;
  logger: Logger;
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
  const end = Math.min(input.end ?? start + DEFAULT_WINDOW_SECONDS, video.duration);
  if (start >= end) {
    throw new PaseoToolInputError(
      `start must be before end, and the video is ${Number(video.duration.toFixed(2))}s long`,
    );
  }
  return { start, end };
}

function frameTimes(parts: PagePart[]): number[] {
  return parts.flatMap((part) => (part.kind === "frame" ? [part.time] : []));
}

/** The stretch of time covered by a page's sound pieces, which are always consecutive. */
function soundWindow(parts: PagePart[]): TimeWindow | null {
  const pieces = parts.filter((part) => part.kind === "sound");
  const [first] = pieces;
  return first ? { start: first.start, end: pieces.at(-1)!.end } : null;
}

/** Each frame and sound piece on its own, named by time, as Codex's hosted video tool returns them. */
async function createSeparateMedia(
  video: VideoFile,
  parts: PagePart[],
  shown: ShownFrame[],
  resolution: Resolution,
  signal: AbortSignal | undefined,
): Promise<ContentBlock[]> {
  const { width, height } = resolveFrameSize(video, resolution);
  const frames = await withVideoDirectory(async (directory) => {
    const files = await extractFrames(
      video,
      {
        times: shown.map((frame) => frame.appearsAt),
        directory,
        filters: () => `scale=${width}:${height}`,
      },
      signal,
    );
    return Promise.all(files.map((file) => readFile(file, "base64")));
  });
  const blocks: ContentBlock[] = [];
  let index = 0;
  for (const part of parts) {
    if (part.kind === "frame") {
      blocks.push(
        { type: "text", text: `Frame at ${shown[index]!.label} seconds.` },
        { type: "image", data: frames[index]!, mimeType: "image/png" },
      );
      index += 1;
    } else {
      const sound = await extractSound(video, part, signal);
      blocks.push(
        { type: "text", text: `Audio [${part.start.toFixed(3)}s, ${part.end.toFixed(3)}s]` },
        { type: "audio", data: sound.toString("base64"), mimeType: "audio/wav" },
      );
    }
  }
  return blocks;
}

async function createSheet(
  video: VideoFile,
  shown: ShownFrame[],
  signal: AbortSignal | undefined,
): Promise<ContentBlock[]> {
  if (shown.length === 0) return [];
  const sheet = await createContactSheet(video, shown, signal);
  const labels = shown.map((frame) => `${frame.label}s`);
  return [
    { type: "text", text: `Frames, left to right and then down: ${labels.join(", ")}.` },
    { type: "image", data: sheet.toString("base64"), mimeType: "image/jpeg" },
  ];
}

function describeAudioStatus(video: VideoFile, wantsSound: boolean, page: VideoPage): string {
  if (!wantsSound) return "not_requested";
  if (!video.hasAudio) return "no_track";
  return page.parts.some((part) => part.kind === "sound") ? "present" : "pending";
}

export function registerVideoTools(options: VideoToolsOptions): void {
  const transcribe = async (
    video: VideoFile,
    window: TimeWindow,
    signal: AbortSignal | undefined,
  ): Promise<ContentBlock> => {
    const range = `[${window.start.toFixed(3)}s, ${window.end.toFixed(3)}s]`;
    const gateway = options.getGateway();
    if (!gateway) {
      return {
        type: "text",
        text: `Transcript ${range}: unavailable, because CLIProxyAPI is not set up.`,
      };
    }
    try {
      const sound = await extractSound(video, window, signal);
      const text = await transcribeWithGateway({ ...gateway, signal }, sound);
      return { type: "text", text: `Transcript ${range}: ${text || "no speech"}` };
    } catch (error) {
      signal?.throwIfAborted();
      options.logger.warn({ err: error }, "Could not transcribe video sound");
      const reason = error instanceof Error ? error.message : "unknown error";
      return { type: "text", text: `Transcript ${range}: failed. ${reason}` };
    }
  };

  options.registerTool(
    "view_video",
    {
      title: "View video",
      description:
        "Watch a video file on this host: frames with their times, plus the sound or a transcript. The first text block has the metadata. For an overview choose an fps that gives about 8 to 12 frames, such as 0.2 for a minute. Then inspect short windows, with a higher fps for fast action or one frame at a higher resolution for small text. A page holds 12 frames; pass next_cursor for the next one. Movement between frames is not visible. Without audio blocks in the result you have not heard the soundtrack, so do not claim to.",
      inputSchema,
    },
    (input, context) =>
      withProgress(context, async () => {
        const { signal } = context;
        const forwardsMedia = options.forwardsMedia();
        const video = await openInputVideo(input, options.resolveCallerCwd(), signal);
        const window = resolveWindow(input, video);
        const requested = new Set(
          input.modalities ?? ["frames", forwardsMedia ? "audio" : "transcript"],
        );
        const hears = forwardsMedia && requested.has("audio");
        const reads = requested.has("transcript") || (requested.has("audio") && !forwardsMedia);
        const page = planPage(
          {
            window,
            fps: input.fps ?? 1,
            frames: requested.has("frames"),
            sound: (hears || reads) && video.hasAudio,
            soundPiecesPerPage: hears ? HEARD_PIECES_PER_PAGE : TRANSCRIBED_PIECES_PER_PAGE,
          },
          input.cursor,
        );
        if (!page) throw new PaseoToolInputError("cursor must be next_cursor from a previous page");

        const spoken = reads ? soundWindow(page.parts) : null;
        const visible = hears ? page.parts : page.parts.filter((part) => part.kind === "frame");
        const times = frameTimes(page.parts);
        const shown =
          times.length > 0
            ? findShownFrames(
                times,
                await readFrameTimes(video, times[0]!, times.at(-1)!, signal),
                window.start,
              )
            : [];
        const [media, transcript] = await Promise.all([
          forwardsMedia
            ? createSeparateMedia(video, visible, shown, input.resolution ?? 360, signal)
            : createSheet(video, shown, signal),
          spoken ? transcribe(video, spoken, signal) : null,
        ]);
        const metadata = {
          duration_seconds: video.duration,
          width: video.width,
          height: video.height,
          source_fps: video.fps,
          has_audio: video.hasAudio,
          window_seconds: [window.start, window.end],
          frame_count: shown.length,
          audio_status: describeAudioStatus(video, hears || reads, page),
          ...(page.nextCursor ? { next_cursor: page.nextCursor } : {}),
        };
        return {
          content: [
            { type: "text", text: JSON.stringify(metadata) },
            ...media,
            ...(transcript ? [transcript] : []),
          ],
          structuredContent: ensureValidJson(metadata),
        };
      }),
  );
}
