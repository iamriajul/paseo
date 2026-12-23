import { execFileSync, spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { loadPhoton } from "../preprocess-image.js";
import { layoutSheet } from "../video/contact-sheet.js";
import { findShownFrames, planPage, resolveFrameSize, type PagePart } from "../video/video-page.js";
import { registerVideoTools, type VideoToolsOptions } from "./video-tools.js";
import type { PaseoToolResult } from "./types.js";

const hasFfmpeg = ["ffmpeg", "ffprobe"].every(
  (name) => spawnSync(name, ["-version"], { stdio: "ignore" }).status === 0,
);

describe("video pages", () => {
  const request = {
    window: { start: 0, end: 25 },
    fps: 1,
    frames: true,
    sound: true,
    soundPiecesPerPage: 6,
  };
  const outline = (parts: PagePart[] | undefined) =>
    parts?.map((part) => (part.kind === "frame" ? part.time : `${part.start}-${part.end}`));

  it("returns twelve frames a page, with each sound piece after the frames it covers", () => {
    const first = planPage(request);
    expect(outline(first?.parts)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, "0-10", 10, 11]);
    const second = planPage(request, first!.nextCursor!);
    expect(outline(second?.parts)).toEqual([
      12,
      13,
      14,
      15,
      16,
      17,
      18,
      19,
      "10-20",
      20,
      21,
      22,
      23,
    ]);
    const last = planPage(request, second!.nextCursor!);
    expect(outline(last?.parts)).toEqual([24, "20-25"]);
    expect(last?.nextCursor).toBeNull();
  });

  it("does not drift past the end of the window", () => {
    const page = planPage({ ...request, window: { start: 0, end: 0.3 }, fps: 10, sound: false });
    expect(outline(page?.parts)).toEqual([0, 0.1, 0.2]);
    expect(page?.nextCursor).toBeNull();
  });

  it("pages sound alone and refuses a cursor it did not issue", () => {
    const sound = { ...request, window: { start: 5, end: 80 }, frames: false };
    const first = planPage(sound);
    expect(outline(first?.parts)).toHaveLength(6);
    expect(outline(planPage(sound, first!.nextCursor!)?.parts)).toEqual(["65-75", "75-80"]);
    expect(planPage(sound, "abc")).toBeNull();
  });

  it("caps the short side without enlarging, and takes an exact size as it is", () => {
    const video = { width: 1920, height: 1080 };
    expect(resolveFrameSize(video, 360)).toEqual({ width: 640, height: 360 });
    expect(resolveFrameSize(video, 2000)).toEqual(video);
    expect(resolveFrameSize({ width: 1080, height: 1920 }, 360)).toEqual({
      width: 360,
      height: 640,
    });
    expect(resolveFrameSize(video, { width: 100, height: 100 })).toEqual({
      width: 100,
      height: 100,
    });
  });

  it("rounds sizes up, as the hosted tool does", () => {
    expect(resolveFrameSize({ width: 1920, height: 1080 }, 196)).toEqual({
      width: 349,
      height: 196,
    });
  });

  it("shows the frame on screen at each time, but none from before the window", () => {
    const frames = [0, 0.5, 0.9, 2];
    expect(findShownFrames([0.4, 0.9, 1.9], frames, 0)).toEqual([
      { appearsAt: 0, label: 0.4 },
      { appearsAt: 0.9, label: 0.9 },
      { appearsAt: 0.9, label: 1.9 },
    ]);
    expect(findShownFrames([0.6, 1], frames, 0.6)).toEqual([
      { appearsAt: 0.9, label: 0.9 },
      { appearsAt: 0.9, label: 1 },
    ]);
    // A still recording may have no new frame for a while; the picture on screen is the answer.
    expect(findShownFrames([1.2], frames, 1.2)).toEqual([{ appearsAt: 0.9, label: 1.2 }]);
  });

  it("lays a sheet out with frames as large as fit and few empty cells", () => {
    expect(layoutSheet(1, { width: 1280, height: 720 })).toMatchObject({ frameWidth: 1280 });
    expect(layoutSheet(9, { width: 1280, height: 720 })).toMatchObject({ columns: 3, rows: 3 });
    expect(layoutSheet(9, { width: 64, height: 48 })).toMatchObject({ columns: 3, frameWidth: 64 });
  });
});

describe.skipIf(!hasFfmpeg)("view_video", () => {
  let directory: string;
  let gateway: Server;
  let transcriptions: string[];

  function ffmpeg(...args: string[]): void {
    execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd: directory });
  }

  beforeAll(async () => {
    directory = await createTempDir("paseo-video-tool-", { cleanup: "manual" });
    const colors = ["blue", "yellow", "red"].flatMap((color) => [
      "-f",
      "lavfi",
      "-i",
      `color=${color}:s=320x180:d=2:r=25`,
    ]);
    ffmpeg(
      ...colors,
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=880:duration=6",
      "-filter_complex",
      "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
      "-map",
      "[v]",
      "-map",
      "3:a",
      "-c:v",
      "mpeg4",
      "-q:v",
      "2",
      "-c:a",
      "aac",
      "clip.mp4",
    );
    ffmpeg("-i", "clip.mp4", "-an", "-c:v", "copy", "silent.mkv");
    // A live recording: the header is written before the length is known.
    ffmpeg("-i", "clip.mp4", "-c", "copy", "-f", "matroska", "-live", "1", "live.webm");
    gateway = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += Buffer.from(chunk).toString("latin1");
      transcriptions.push(`${request.url} ${body}`);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ text: "hello there" }));
    });
    await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    await new Promise((resolve) => gateway.close(resolve));
    await removeTempDir(directory);
  });

  async function view(
    input: Record<string, unknown>,
    options: { forwardsMedia?: boolean; withGateway?: boolean } = {},
  ): Promise<PaseoToolResult> {
    transcriptions = [];
    type Registration = Parameters<VideoToolsOptions["registerTool"]>;
    const registered: Registration[] = [];
    const { port } = gateway.address() as AddressInfo;
    registerVideoTools({
      registerTool: (...registration) => registered.push(registration),
      getGateway: () =>
        options.withGateway === false
          ? null
          : { baseUrl: `http://127.0.0.1:${port}`, apiKey: "gateway-key" },
      resolveCallerCwd: () => directory,
      forwardsMedia: () => options.forwardsMedia ?? false,
      logger: createTestLogger(),
    });
    const [, config, handler] = registered[0]!;
    const schema = z.object(config.inputSchema as z.ZodRawShape);
    return handler(schema.parse(input) as Parameters<typeof handler>[0], {});
  }

  function metadata(result: PaseoToolResult): unknown {
    return JSON.parse(z.string().parse(result.content[0]?.text));
  }

  const types = (result: PaseoToolResult) => result.content.map((block) => block.type);
  const texts = (result: PaseoToolResult) => result.content.flatMap((block) => block.text ?? []);

  /** The color in the middle of each grid cell of each image, in reading order. */
  async function cellColors(result: PaseoToolResult, columns = 1, rows = 1): Promise<string[]> {
    const photon = await loadPhoton();
    return result.content
      .filter((block) => block.type === "image")
      .flatMap((block) => {
        const image = photon.PhotonImage.new_from_byteslice(
          Buffer.from(z.string().parse(block.data), "base64"),
        );
        const [width, height] = [image.get_width(), image.get_height()];
        const pixels = image.get_raw_pixels();
        image.free();
        return Array.from({ length: columns * rows }, (_, cell) => {
          const x = Math.floor((width / columns) * ((cell % columns) + 0.5));
          const y = Math.floor((height / rows) * (Math.floor(cell / columns) + 0.5));
          const offset = (y * width + x) * 4;
          const [red, green, blue] = pixels.slice(offset, offset + 3);
          if (blue! > 150) return "blue";
          if (green! > 150) return "yellow";
          return red! > 150 ? "red" : "other";
        });
      });
  }

  it("gives Codex separate timed frames and the sound itself", async () => {
    const result = await view(
      { path: "clip.mp4", fps: 0.5, start: 1, resolution: 90 },
      { forwardsMedia: true },
    );
    expect(metadata(result)).toEqual({
      duration_seconds: 6,
      width: 320,
      height: 180,
      source_fps: 25,
      has_audio: true,
      window_seconds: [1, 6],
      frame_count: 3,
      audio_status: "present",
    });
    expect(texts(result).slice(1)).toEqual([
      "Frame at 1 seconds.",
      "Frame at 3 seconds.",
      "Frame at 5 seconds.",
      "Audio [1.000s, 6.000s]",
    ]);
    expect(await cellColors(result)).toEqual(["blue", "yellow", "red"]);
    const wav = Buffer.from(z.string().parse(result.content.at(-1)?.data), "base64");
    expect(wav.readUInt32LE(24)).toBe(24_000);
    expect(wav.byteLength / 48_000).toBeCloseTo(5, 1);
    expect(transcriptions).toEqual([]);
  });

  it("continues where the last page stopped", async () => {
    const input = { path: "clip.mp4", fps: 4, modalities: ["frames"], resolution: 90 };
    const first = await view(input, { forwardsMedia: true });
    expect(metadata(first)).toMatchObject({ frame_count: 12, next_cursor: "12.0" });
    const second = await view({ ...input, cursor: "12.0" }, { forwardsMedia: true });
    expect(texts(second)[1]).toBe("Frame at 3 seconds.");
    expect(metadata(second)).not.toHaveProperty("next_cursor");
    expect(types(second).filter((type) => type === "image")).toHaveLength(12);
  });

  it("gives other agents one labelled sheet and a transcript", async () => {
    const result = await view({ path: "clip.mp4", fps: 1, start: 1, end: 5 });
    expect(types(result)).toEqual(["text", "text", "image", "text"]);
    expect(texts(result)[1]).toContain("1s, 2s, 3s, 4s.");
    expect(await cellColors(result, 2, 2)).toEqual(["blue", "yellow", "yellow", "red"]);
    expect(texts(result)[2]).toBe("Transcript [1.000s, 5.000s]: hello there");
    expect(transcriptions).toHaveLength(1);
    expect(transcriptions[0]).toContain("/v1/audio/transcriptions");
    expect(transcriptions[0]).toContain("chatgpt-transcribe");
    const alone = await view({ path: "clip.mp4" }, { withGateway: false });
    expect(texts(alone).at(-1)).toContain("CLIProxyAPI is not set up");
  });

  it("says when sound is missing, unwanted or metadata is all that was asked", async () => {
    const silent = await view({ path: "silent.mkv", fps: 0.1 }, { forwardsMedia: true });
    expect(metadata(silent)).toMatchObject({ has_audio: false, audio_status: "no_track" });
    expect(types(silent)).toEqual(["text", "text", "image"]);
    const facts = await view({ path: "clip.mp4", modalities: [] });
    expect(types(facts)).toEqual(["text"]);
    expect(metadata(facts)).toMatchObject({ frame_count: 0, audio_status: "not_requested" });
    expect(transcriptions).toEqual([]);
  });

  it("measures a recording whose header has no duration", async () => {
    const probe = execFileSync(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration", "-of", "json", "live.webm"],
      { cwd: directory, encoding: "utf8" },
    );
    expect(JSON.parse(probe).format).not.toHaveProperty("duration");
    const result = await view({ path: "live.webm", fps: 0.5 }, { forwardsMedia: true });
    expect(metadata(result)).toMatchObject({ frame_count: 3, audio_status: "present" });
    expect(await cellColors(result)).toEqual(["blue", "yellow", "red"]);
  });

  it("refuses playlists, which could make ffmpeg read other files", async () => {
    await writeFile(path.join(directory, "list.mp4"), "#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n");
    await writeFile(path.join(directory, "concat.mp4"), "ffconcat version 1.0\nfile clip.mp4\n");
    await expect(view({ path: "list.mp4" })).rejects.toThrow("Not an MP4");
    await expect(view({ path: "concat.mp4" })).rejects.toThrow("Not an MP4");
    await expect(view({ path: "missing.mp4" })).rejects.toThrow("Video not found");
    await expect(view({ path: "clip.mp4", start: 9 })).rejects.toThrow("6s long");
    await expect(view({ path: "clip.mp4", cursor: "x" })).rejects.toThrow("next_cursor");
  });
});
