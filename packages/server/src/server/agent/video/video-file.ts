import { open } from "node:fs/promises";
import { z } from "zod";
import { findExecutable } from "../../../executable-resolution/executable-resolution.js";
import { execCommand } from "../../../utils/spawn.js";

const COMMAND_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export interface VideoFile {
  path: string;
  /** The one demuxer ffmpeg may use, chosen from the file's own bytes. */
  demuxer: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

const ProbeSchema = z.object({
  format: z.object({ duration: z.coerce.number().optional() }).optional(),
  streams: z.array(
    z.object({
      codec_type: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      avg_frame_rate: z.string().optional(),
      side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional(),
    }),
  ),
});

function detectDemuxer(header: Buffer): string | null {
  const boxType = header.toString("latin1", 4, 8);
  if (["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(boxType)) return "mov";
  if (header.readUInt32BE(0) === 0x1a45dfa3) return "matroska";
  if (header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 12) === "AVI ") {
    return "avi";
  }
  return header.toString("latin1", 0, 4) === "GIF8" ? "gif" : null;
}

/**
 * Input arguments that keep ffmpeg to this one file. Left to guess, it accepts playlists,
 * which can name other local files and URLs.
 */
export function videoInputArgs(video: Pick<VideoFile, "path" | "demuxer">): string[] {
  return ["-protocol_whitelist", "file", "-f", video.demuxer, "-i", `file:${video.path}`];
}

export async function runVideoCommand(
  name: "ffmpeg" | "ffprobe",
  args: string[],
  signal?: AbortSignal,
): Promise<string> {
  const executable = await findExecutable(name, { probe: false });
  if (!executable) {
    throw new Error("Viewing video needs ffmpeg and ffprobe. Install ffmpeg on this host.");
  }
  const { stdout } = await execCommand(executable, ["-v", "error", ...args], {
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT_BYTES,
    signal,
  });
  return stdout;
}

function parseFrameRate(rate: string | undefined): number {
  const [numerator, denominator] = (rate ?? "").split("/").map(Number);
  const fps = (numerator ?? 0) / (denominator ?? 1);
  return Number.isFinite(fps) && fps > 0 ? fps : 25;
}

/** Browser recordings are written as they stream, so their header has no duration. */
async function measureDuration(
  input: Pick<VideoFile, "path" | "demuxer">,
  signal?: AbortSignal,
): Promise<number> {
  const packets = await runVideoCommand(
    "ffprobe",
    [
      "-select_streams",
      "v:0",
      "-show_entries",
      "packet=pts_time",
      "-of",
      "csv=p=0",
      ...videoInputArgs(input),
    ],
    signal,
  );
  let last = 0;
  for (const line of packets.split("\n")) last = Math.max(last, Number.parseFloat(line) || 0);
  return last;
}

/** Reads a video's facts, or returns null when the file is not a supported video. */
export async function openVideoFile(path: string, signal?: AbortSignal): Promise<VideoFile | null> {
  const handle = await open(path, "r");
  const header = Buffer.alloc(12);
  try {
    await handle.read(header, 0, header.length, 0);
  } finally {
    await handle.close();
  }
  const demuxer = detectDemuxer(header);
  if (!demuxer) return null;

  const input = { path, demuxer };
  const probe = ProbeSchema.parse(
    JSON.parse(
      await runVideoCommand(
        "ffprobe",
        ["-print_format", "json", "-show_format", "-show_streams", ...videoInputArgs(input)],
        signal,
      ),
    ),
  );
  const stream = probe.streams.find((candidate) => candidate.codec_type === "video");
  if (!stream?.width || !stream.height) return null;
  const rotation = stream.side_data_list?.find((data) => data.rotation !== undefined)?.rotation;
  const isSideways = Math.abs(rotation ?? 0) % 180 === 90;
  const fps = parseFrameRate(stream.avg_frame_rate);
  return {
    ...input,
    duration: probe.format?.duration || (await measureDuration(input, signal)) + 1 / fps,
    width: isSideways ? stream.height : stream.width,
    height: isSideways ? stream.width : stream.height,
    fps,
    hasAudio: probe.streams.some((candidate) => candidate.codec_type === "audio"),
  };
}
