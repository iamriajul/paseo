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
  /** The timestamp the file starts at. Times in this module count from there. */
  startTime: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

const ProbeSchema = z.object({
  format: z
    .object({
      format_name: z.string().optional(),
      duration: z.coerce.number().optional(),
      start_time: z.coerce.number().optional(),
    })
    .optional(),
  streams: z.array(
    z.object({
      codec_type: z.string().optional(),
      codec_name: z.string().optional(),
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

function detectAudioDemuxer(header: Buffer): string | null {
  const videoDemuxer = detectDemuxer(header);
  if (videoDemuxer && videoDemuxer !== "gif") return videoDemuxer;
  if (header.toString("latin1", 0, 4) === "RIFF" && header.toString("latin1", 8, 12) === "WAVE") {
    return "wav";
  }
  if (header.toString("latin1", 0, 4) === "OggS") return "ogg";
  if (header.toString("latin1", 0, 4) === "fLaC") return "flac";
  const prefix = header.toString("latin1", 0, 9);
  if (prefix.startsWith("#!AMR\n") || prefix.startsWith("#!AMR-WB\n")) return "amr";
  if (header.toString("latin1", 0, 3) === "ID3") return "mp3";
  if (header.toString("latin1", 0, 4) === "ADIF") return "aac";
  const b0 = header[0] ?? 0;
  const b1 = header[1] ?? 0;
  if (b0 === 0xff && (b1 & 0xe0) === 0xe0) {
    // Layer bits (b1 & 0x06): 00 indicates ADTS AAC; 01/10/11 indicates MPEG Layer I/II/III.
    return (b1 & 0x06) === 0 ? "aac" : "mp3";
  }
  return null;
}

export interface AudioFile {
  path: string;
  /** The one demuxer ffmpeg may use, chosen from the file's own bytes. */
  demuxer: string;
  formatName: string;
  audioCodec: string | undefined;
  hasVideo: boolean;
  duration: number;
  startTime: number;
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

async function readPacketTimes(
  input: Pick<VideoFile, "path" | "demuxer">,
  interval: string | null,
  signal?: AbortSignal,
  streamSelector: "v:0" | "a:0" = "v:0",
): Promise<number[]> {
  const packets = await runVideoCommand(
    "ffprobe",
    [
      "-select_streams",
      streamSelector,
      "-show_entries",
      "packet=pts_time",
      "-of",
      "csv=p=0",
      ...(interval ? ["-read_intervals", interval] : []),
      ...videoInputArgs(input),
    ],
    signal,
  );
  return packets
    .split("\n")
    .map((line) => Number.parseFloat(line))
    .filter((time) => Number.isFinite(time))
    .toSorted((a, b) => a - b);
}

/** When each frame around a stretch of the video appears. Recordings often have uneven frame rates. */
export async function readFrameTimes(
  video: VideoFile,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<number[]> {
  // The frame on screen at `start` may have appeared well before it in a still recording.
  const from = Math.max(0, start - 2) + video.startTime;
  let times = await readPacketTimes(video, `${from}%${end + 1 + video.startTime}`, signal);
  if (times.length === 0) times = await readPacketTimes(video, null, signal);
  return times.map((time) => time - video.startTime);
}

/** Browser recordings are written as they stream, so their header has no duration. */
async function measureDuration(
  input: Pick<VideoFile, "path" | "demuxer">,
  signal?: AbortSignal,
  streamSelector: "v:0" | "a:0" = "v:0",
): Promise<number> {
  return (await readPacketTimes(input, null, signal, streamSelector)).at(-1) ?? 0;
}

async function readHeaderBytes(path: string, length: number): Promise<Buffer> {
  const handle = await open(path, "r");
  const header = Buffer.alloc(length);
  try {
    await handle.read(header, 0, header.length, 0);
  } finally {
    await handle.close();
  }
  return header;
}

async function probeMediaFile(input: Pick<VideoFile, "path" | "demuxer">, signal?: AbortSignal) {
  return ProbeSchema.parse(
    JSON.parse(
      await runVideoCommand(
        "ffprobe",
        ["-print_format", "json", "-show_format", "-show_streams", ...videoInputArgs(input)],
        signal,
      ),
    ),
  );
}

/** Reads a video's facts, or returns null when the file is not a supported video. */
export async function openVideoFile(path: string, signal?: AbortSignal): Promise<VideoFile | null> {
  const header = await readHeaderBytes(path, 12);
  const demuxer = detectDemuxer(header);
  if (!demuxer) return null;

  const input = { path, demuxer };
  const probe = await probeMediaFile(input, signal);
  const stream = probe.streams.find((candidate) => candidate.codec_type === "video");
  if (!stream?.width || !stream.height) return null;
  const rotation = stream.side_data_list?.find((data) => data.rotation !== undefined)?.rotation;
  const isSideways = Math.abs(rotation ?? 0) % 180 === 90;
  const fps = parseFrameRate(stream.avg_frame_rate);
  return {
    ...input,
    duration: probe.format?.duration || (await measureDuration(input, signal)) + 1 / fps,
    startTime: probe.format?.start_time ?? 0,
    width: isSideways ? stream.height : stream.width,
    height: isSideways ? stream.width : stream.height,
    fps,
    hasAudio: probe.streams.some((candidate) => candidate.codec_type === "audio"),
  };
}

/** Reads an audio file or video file's audio track facts, or returns null when unsupported. */
export async function openAudioFile(path: string, signal?: AbortSignal): Promise<AudioFile | null> {
  const header = await readHeaderBytes(path, 16);
  const demuxer = detectAudioDemuxer(header);
  if (!demuxer) return null;

  const input = { path, demuxer };
  const probe = await probeMediaFile(input, signal);
  const audioStream = probe.streams.find((candidate) => candidate.codec_type === "audio");
  if (!audioStream) return null;

  const startTime = probe.format?.start_time ?? 0;
  const rawDuration = probe.format?.duration;
  const duration =
    rawDuration && Number.isFinite(rawDuration) && rawDuration > 0
      ? rawDuration
      : Math.max(0, (await measureDuration(input, signal, "a:0")) - startTime);

  return {
    ...input,
    formatName: probe.format?.format_name ?? demuxer,
    audioCodec: audioStream.codec_name,
    hasVideo: probe.streams.some((candidate) => candidate.codec_type === "video"),
    duration,
    startTime,
  };
}
