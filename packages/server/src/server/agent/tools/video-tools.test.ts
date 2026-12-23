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
import { layoutSheet, sampleTimes } from "../video/contact-sheet.js";
import { registerVideoTools, type VideoToolsOptions } from "./video-tools.js";
import type { PaseoToolResult } from "./types.js";

const hasFfmpeg = ["ffmpeg", "ffprobe"].every(
  (name) => spawnSync(name, ["-version"], { stdio: "ignore" }).status === 0,
);

describe("video sampling", () => {
  const video = {
    path: "/clip.mp4",
    demuxer: "mov",
    duration: 6,
    width: 1280,
    height: 720,
    fps: 30,
    hasAudio: true,
  };

  it("spreads frames over the window and stays before the end of the last frame", () => {
    expect(sampleTimes(3, { start: 0, end: 6 }, video)).toEqual([1, 3, 5]);
    expect(sampleTimes(2, { start: 5.98, end: 6 }, video)).toEqual([5.95]);
  });

  it("shows frames as large as the sheet allows without enlarging them", () => {
    expect(layoutSheet(1, video)).toEqual({
      columns: 1,
      rows: 1,
      frameWidth: 1280,
      frameHeight: 720,
    });
    expect(layoutSheet(4, video)).toMatchObject({ columns: 2, rows: 2, frameWidth: 748 });
    expect(layoutSheet(4, { width: 720, height: 1280 })).toMatchObject({ columns: 2, rows: 2 });
    expect(layoutSheet(9, { width: 64, height: 48 })).toMatchObject({
      columns: 3,
      rows: 3,
      frameWidth: 64,
      frameHeight: 48,
    });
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
    options: { forwardsSound?: boolean; withGateway?: boolean } = {},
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
      forwardsSound: () => options.forwardsSound ?? false,
      logger: createTestLogger(),
    });
    const [, config, handler] = registered[0]!;
    const schema = z.object(config.inputSchema as z.ZodRawShape);
    return handler(schema.parse(input) as Parameters<typeof handler>[0], {});
  }

  /** The color in the middle of each grid cell, in reading order. */
  async function cellColors(result: PaseoToolResult, columns: number, rows: number) {
    const block = result.content.find((candidate) => candidate.type === "image");
    const photon = await loadPhoton();
    const sheet = photon.PhotonImage.new_from_byteslice(
      Buffer.from(z.string().parse(block?.data), "base64"),
    );
    const [width, height] = [sheet.get_width(), sheet.get_height()];
    const pixels = sheet.get_raw_pixels();
    sheet.free();
    return Array.from({ length: columns * rows }, (_, cell) => {
      const x = Math.floor((width / columns) * ((cell % columns) + 0.5));
      const y = Math.floor((height / rows) * (Math.floor(cell / columns) + 0.5));
      const offset = (y * width + x) * 4;
      const [red, green, blue] = pixels.slice(offset, offset + 3);
      if (blue! > 150) return "blue";
      if (green! > 150) return "yellow";
      return red! > 150 ? "red" : "other";
    });
  }

  it("returns labelled frames in time order and says when each was taken", async () => {
    const result = await view({ path: "clip.mp4", frames: 4, start: 1, end: 5 });
    expect(result.content[0]?.text).toContain("Frames, left to right and then down: 1.5s, 2.5s");
    expect(result.structuredContent).toMatchObject({
      width: 320,
      height: 180,
      fps: 25,
      hasAudio: true,
      start: 1,
      end: 5,
      frameTimes: [1.5, 2.5, 3.5, 4.5],
    });
    expect(await cellColors(result, 2, 2)).toEqual(["blue", "yellow", "yellow", "red"]);
    const single = await view({ path: "clip.mp4", frames: 1, start: 4, end: 6 });
    expect(await cellColors(single, 1, 1)).toEqual(["red"]);
  });

  it("gives a provider that forwards sound the window's sound and transcript", async () => {
    const result = await view(
      { path: "clip.mp4", frames: 0, start: 2, end: 4 },
      { forwardsSound: true },
    );
    expect(result.content.map((block) => block.type)).toEqual(["text", "text", "audio"]);
    expect(result.content[1]?.text).toContain("hello there");
    const wav = Buffer.from(z.string().parse(result.content[2]?.data), "base64");
    expect(wav.toString("latin1", 0, 4)).toBe("RIFF");
    expect(wav.byteLength / 32_000).toBeCloseTo(2, 1);
    expect(transcriptions).toHaveLength(1);
    expect(transcriptions[0]).toContain("/v1/audio/transcriptions");
    expect(transcriptions[0]).toContain("chatgpt-transcribe");
  });

  it("tells other agents what they cannot hear", async () => {
    const heard = await view({ path: "clip.mp4", frames: 0 });
    expect(heard.content.map((block) => block.type)).toEqual(["text", "text"]);
    expect(heard.content[1]?.text).toContain("hello there");
    expect(heard.content[1]?.text).toContain("cannot hear music");
    const alone = await view({ path: "clip.mp4", frames: 0 }, { withGateway: false });
    expect(alone.content[1]?.text).toContain("not transcribed");
  });

  it("leaves sound alone when it is off or the video has none", async () => {
    const off = await view({ path: "clip.mp4", frames: 1, audio: false }, { forwardsSound: true });
    expect(off.content.map((block) => block.type)).toEqual(["text", "image"]);
    const silent = await view({ path: "silent.mkv", frames: 1 }, { forwardsSound: true });
    expect(silent.content[0]?.text).toContain("no sound");
    expect(silent.content.map((block) => block.type)).toEqual(["text", "image"]);
    expect(transcriptions).toEqual([]);
  });

  it("refuses playlists, which could make ffmpeg read other files", async () => {
    await writeFile(path.join(directory, "list.mp4"), "#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n");
    await writeFile(path.join(directory, "concat.mp4"), "ffconcat version 1.0\nfile clip.mp4\n");
    await expect(view({ path: "list.mp4" })).rejects.toThrow("Not an MP4");
    await expect(view({ path: "concat.mp4" })).rejects.toThrow("Not an MP4");
    await expect(view({ path: "missing.mp4" })).rejects.toThrow("Video not found");
    await expect(view({ path: "clip.mp4", start: 9 })).rejects.toThrow("6s long");
  });
});
