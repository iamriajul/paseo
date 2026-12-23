import type { VideoFile } from "./video-file.js";

export const FRAMES_PER_PAGE = 12;
const SOUND_PIECE_SECONDS = 10;

export interface TimeWindow {
  start: number;
  end: number;
}

export interface PageRequest {
  window: TimeWindow;
  fps: number;
  frames: boolean;
  sound: boolean;
  soundPiecesPerPage: number;
}

export type PagePart = { kind: "frame"; time: number } | ({ kind: "sound" } & TimeWindow);

export interface VideoPage {
  parts: PagePart[];
  nextCursor: string | null;
  soundPending: boolean;
}

/** A cursor counts what earlier pages returned: "<frames>.<sound pieces>". */
function parseCursor(cursor: string | undefined): [frame: number, piece: number] | null {
  if (cursor === undefined) return [0, 0];
  const match = /^(\d{1,7})\.(\d{1,7})$/.exec(cursor);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/**
 * The frames and sound pieces of one page, in time order. A piece follows the frames it covers.
 * Returns null for a cursor this function did not issue.
 */
export function planPage(request: PageRequest, cursor?: string): VideoPage | null {
  const position = parseCursor(cursor);
  if (!position) return null;
  let [frame, piece] = position;
  const { start, end } = request.window;

  const nextFrame = (): number | null => {
    // Rounding keeps 0.1 steps from drifting past the end of the window.
    const time = Math.round((start + frame / request.fps) * 1e6) / 1e6;
    return request.frames && time < end ? time : null;
  };
  const nextSound = (): TimeWindow | null => {
    const from = start + piece * SOUND_PIECE_SECONDS;
    return request.sound && from < end
      ? { start: from, end: Math.min(end, from + SOUND_PIECE_SECONDS) }
      : null;
  };

  const parts: PagePart[] = [];
  let frames = 0;
  let pieces = 0;
  while (frames < FRAMES_PER_PAGE && pieces < request.soundPiecesPerPage) {
    const time = nextFrame();
    const sound = nextSound();
    if (sound && (time === null || sound.end <= time)) {
      parts.push({ kind: "sound", ...sound });
      piece += 1;
      pieces += 1;
    } else if (time !== null) {
      parts.push({ kind: "frame", time });
      frame += 1;
      frames += 1;
    } else {
      break;
    }
  }
  const soundPending = nextSound() !== null;
  return {
    parts,
    nextCursor: soundPending || nextFrame() !== null ? `${frame}.${piece}` : null,
    soundPending,
  };
}

export type Resolution = number | { width: number; height: number };

/** A number caps the short side and never enlarges. A pair is the exact output size. */
export function resolveFrameSize(
  video: Pick<VideoFile, "width" | "height">,
  resolution: Resolution,
): { width: number; height: number } {
  if (typeof resolution !== "number") return resolution;
  const scale = Math.min(1, resolution / Math.min(video.width, video.height));
  return {
    width: Math.ceil(video.width * scale - 1e-6),
    height: Math.ceil(video.height * scale - 1e-6),
  };
}

export interface ShownFrame {
  /** When this frame appears in the video. */
  appearsAt: number;
  /** The time to name it by. */
  label: number;
}

/**
 * The frame on screen at each time. One that appeared before the window belongs to what came
 * earlier, so the first frame inside the window stands in for it under its own time.
 */
export function findShownFrames(
  times: number[],
  frames: number[],
  windowStart: number,
): ShownFrame[] {
  return times.map((time) => {
    const appearsAt = frames.findLast((frame) => frame <= time + 1e-6) ?? frames[0] ?? time;
    if (appearsAt >= windowStart - 1e-6) return { appearsAt, label: time };
    const inside = frames.find((frame) => frame >= windowStart - 1e-6);
    return inside === undefined || inside - time > 1 / 2
      ? { appearsAt, label: time }
      : { appearsAt: inside, label: Math.round(inside * 1e6) / 1e6 };
  });
}
