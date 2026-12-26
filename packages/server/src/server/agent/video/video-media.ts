import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runVideoCommand, videoInputArgs, type VideoFile } from "./video-file.js";
import type { TimeWindow } from "./video-page.js";

const PARALLEL_SEEKS = 4;
const SEEK_MARGIN_SECONDS = 0.002;

export async function withVideoDirectory<T>(run: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-video-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export interface FrameExtraction {
  /** When each wanted frame appears. */
  times: number[];
  directory: string;
  /** ffmpeg video filters for the frame at `index`. */
  filters: (index: number) => string;
  afterFrame?: (file: string, index: number) => Promise<void>;
}

/** Writes one PNG per time as `<directory>/<index>.png`. */
export async function extractFrames(
  video: VideoFile,
  extraction: FrameExtraction,
  signal?: AbortSignal,
): Promise<string[]> {
  const files = extraction.times.map((_, index) => path.join(extraction.directory, `${index}.png`));
  const pending = [...extraction.times.entries()];
  const work = async (): Promise<void> => {
    for (let next = pending.shift(); next; next = pending.shift()) {
      const [index, time] = next;
      const file = files[index]!;
      await runVideoCommand(
        "ffmpeg",
        [
          "-nostdin",
          "-ss",
          // ffmpeg returns the first frame at or after this, so aim just before the one we want.
          String(Math.max(0, time - SEEK_MARGIN_SECONDS)),
          ...videoInputArgs(video),
          "-frames:v",
          "1",
          "-vf",
          extraction.filters(index),
          "-pix_fmt",
          "rgb24",
          file,
        ],
        signal,
      );
      await extraction.afterFrame?.(file, index);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL_SEEKS }, work));
  return files;
}

/** The window's sound as 24 kHz mono WAV. */
export async function extractSound(
  video: Pick<VideoFile, "path" | "demuxer">,
  window: TimeWindow,
  signal?: AbortSignal,
): Promise<Buffer<ArrayBuffer>> {
  return withVideoDirectory(async (directory) => {
    const file = path.join(directory, "sound.wav");
    await runVideoCommand(
      "ffmpeg",
      [
        "-nostdin",
        "-ss",
        String(window.start),
        "-t",
        String(window.end - window.start),
        ...videoInputArgs(video),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "24000",
        file,
      ],
      signal,
    );
    return readFile(file);
  });
}
