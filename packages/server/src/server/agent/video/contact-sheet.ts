import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadPhoton } from "../preprocess-image.js";
import { runVideoCommand, type VideoFile } from "./video-file.js";
import { extractFrames, withVideoDirectory } from "./video-media.js";
import type { ShownFrame } from "./video-page.js";

const SHEET_SIZE = 1500;
const GAP = 4;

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
  frames: ShownFrame[],
  signal?: AbortSignal,
): Promise<Buffer> {
  const layout = layoutSheet(frames.length, video);
  const labels = frames.map((frame) => createFrameLabel(frame.label, layout.frameHeight));
  return withVideoDirectory(async (directory) => {
    await extractFrames(
      video,
      {
        times: frames.map((frame) => frame.appearsAt),
        directory,
        filters: (index) =>
          `scale=${layout.frameWidth}:${layout.frameHeight},${labelBoxFilter(labels[index]!)}`,
        afterFrame: (file, index) => writeFrameLabel(file, labels[index]!),
      },
      signal,
    );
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
    return readFile(sheet);
  });
}
