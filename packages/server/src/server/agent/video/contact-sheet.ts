import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadPhoton } from "../preprocess-image.js";
import { runVideoCommand, videoInputArgs, type VideoFile } from "./video-file.js";

const SHEET_SIZE = 1500;
const GAP = 4;
const PARALLEL_SEEKS = 4;

export interface TimeWindow {
  start: number;
  end: number;
}

export interface SheetLayout {
  columns: number;
  rows: number;
  frameWidth: number;
  frameHeight: number;
}

/** The grid that shows frames largest while leaving few cells empty. Frames are never enlarged. */
export function layoutSheet(
  frames: number,
  video: Pick<VideoFile, "width" | "height">,
): SheetLayout {
  let best = { columns: 1, scale: 0, score: 0, longestSide: 0 };
  for (let columns = 1; columns <= frames; columns += 1) {
    const rows = Math.ceil(frames / columns);
    const scale = Math.min(
      1,
      (SHEET_SIZE - GAP * (columns - 1)) / columns / video.width,
      (SHEET_SIZE - GAP * (rows - 1)) / rows / video.height,
    );
    const score = scale * (frames / (columns * rows));
    const longestSide = scale * Math.max(columns * video.width, rows * video.height);
    if (score > best.score || (score === best.score && longestSide < best.longestSide)) {
      best = { columns, scale, score, longestSide };
    }
  }
  return {
    columns: best.columns,
    rows: Math.ceil(frames / best.columns),
    frameWidth: Math.max(1, Math.floor(video.width * best.scale)),
    frameHeight: Math.max(1, Math.floor(video.height * best.scale)),
  };
}

/** Evenly spaced times, each in the middle of its share of the window. */
export function sampleTimes(frames: number, window: TimeWindow, video: VideoFile): number[] {
  const step = (window.end - window.start) / frames;
  // A seek past the start of the last frame finds nothing.
  const lastFrame = Math.max(0, video.duration - 1.5 / video.fps);
  const times = Array.from({ length: frames }, (_, index) =>
    Math.min(lastFrame, window.start + step * (index + 0.5)),
  );
  return [...new Set(times.map((time) => Math.round(time * 1000) / 1000))];
}

interface FrameLabel {
  text: string;
  fontSize: number;
}

function createFrameLabel(time: number, frameHeight: number): FrameLabel {
  return {
    text: `${time.toFixed(2)}s`,
    fontSize: Math.round(Math.max(14, Math.min(32, frameHeight / 12))),
  };
}

/** The dark box behind a label. ffmpeg draws it; many builds lack its text filter. */
function labelBoxFilter({ text, fontSize }: FrameLabel): string {
  const width = Math.round(text.length * fontSize * 0.56) + 12;
  return `drawbox=x=0:y=0:w=${width}:h=${fontSize + 8}:color=black:t=fill`;
}

async function writeFrameLabel(file: string, { text, fontSize }: FrameLabel): Promise<void> {
  const photon = await loadPhoton();
  const frame = photon.PhotonImage.new_from_byteslice(await readFile(file));
  try {
    photon.draw_text(frame, text, 6, 3, fontSize);
    await writeFile(file, frame.get_bytes());
  } finally {
    frame.free();
  }
}

/** One JPEG with every frame in a grid, each labelled with its time. */
export async function createContactSheet(
  video: VideoFile,
  times: number[],
  signal?: AbortSignal,
): Promise<Buffer> {
  const layout = layoutSheet(times.length, video);
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-video-"));
  try {
    const pending = [...times.entries()];
    const extractFrames = async (): Promise<void> => {
      for (let next = pending.shift(); next; next = pending.shift()) {
        const [index, time] = next;
        const file = path.join(directory, `${index}.png`);
        const label = createFrameLabel(time, layout.frameHeight);
        const filters = `scale=${layout.frameWidth}:${layout.frameHeight},${labelBoxFilter(label)}`;
        await runVideoCommand(
          "ffmpeg",
          [
            "-nostdin",
            "-ss",
            String(time),
            ...videoInputArgs(video),
            "-frames:v",
            "1",
            "-vf",
            filters,
            "-pix_fmt",
            "rgb24",
            file,
          ],
          signal,
        );
        await writeFrameLabel(file, label);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_SEEKS }, extractFrames));

    const sheet = path.join(directory, "sheet.jpg");
    await runVideoCommand(
      "ffmpeg",
      [
        "-nostdin",
        "-framerate",
        "1",
        "-i",
        path.join(directory, "%d.png"),
        "-vf",
        `tile=${layout.columns}x${layout.rows}:padding=${GAP}`,
        "-frames:v",
        "1",
        "-q:v",
        "3",
        sheet,
      ],
      signal,
    );
    return await readFile(sheet);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The window's sound as 16 kHz mono WAV, about 2 MB a minute. */
export async function extractSound(
  video: VideoFile,
  window: TimeWindow,
  signal?: AbortSignal,
): Promise<Buffer<ArrayBuffer>> {
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-video-"));
  try {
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
        "16000",
        file,
      ],
      signal,
    );
    return await readFile(file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
