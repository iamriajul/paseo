import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import type { BuiltInToolName } from "./tool-metadata.js";
import { registerAudioTools, type AudioToolsOptions } from "./audio-tools.js";

function binaryWorks(name: string): boolean {
  try {
    execFileSync(name, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const hasFfmpeg = binaryWorks("ffmpeg") && binaryWorks("ffprobe");

interface CapturedUpload {
  path: string;
  body: string;
  fileName: string;
  contentType: string;
  language: string | undefined;
}

function extractField(body: string, fieldName: string): string | undefined {
  const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`name="${escaped}"\\r\\n\\r\\n([^\\r]*)`).exec(body);
  return match?.[1];
}

function extractFileMeta(body: string): { fileName: string; contentType: string } {
  const fileMatch = /name="file"; filename="([^"]*)"\r\nContent-Type:\s*([^\r\n]+)/i.exec(body);
  return {
    fileName: fileMatch?.[1] ?? "",
    contentType: fileMatch?.[2]?.trim() ?? "",
  };
}

/** Synthesizes N frames (20ms each) of valid AMR-NB silence (`#!AMR\n` + mode 0 frames). */
function createAmrSilenceBuffer(frameCount: number): Buffer {
  const header = Buffer.from("#!AMR\n", "latin1");
  // Mode 0 (4.75 kbps): 1 header byte (FT=0, Q=1 => 0x04) + 12 speech bytes = 13 bytes per 20ms frame.
  const frame = Buffer.alloc(13, 0);
  frame[0] = 0x04;
  return Buffer.concat([header, ...Array.from({ length: frameCount }, () => frame)]);
}

describe.skipIf(!hasFfmpeg)("transcribe_audio", () => {
  let directory = "";
  let serverUrl = "";
  let server: ReturnType<typeof createServer> | null = null;
  let uploads: CapturedUpload[] = [];
  let nextSegments: Array<{ start: number; end: number; text: string }> | undefined;
  let nextTranscript = "hello world";

  beforeAll(async () => {
    directory = await createTempDir("paseo-audio-tool-", { cleanup: "manual" });
    const run = (args: string[]) =>
      execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { cwd: directory });

    // Generate 2-second speech-tone base WAV and convert across all supported audio/video formats.
    run([
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-ac",
      "1",
      "-ar",
      "24000",
      "clip.wav",
    ]);
    run([
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=5",
      "-ac",
      "1",
      "-ar",
      "24000",
      "long.wav",
    ]);
    run(["-i", "clip.wav", "-c:a", "libopus", "clip.opus"]);
    run(["-i", "clip.wav", "-c:a", "libopus", "clip.ogg"]);
    run(["-i", "clip.wav", "-c:a", "aac", "clip.m4a"]);
    run(["-i", "clip.wav", "-c:a", "libmp3lame", "clip.mp3"]);
    run(["-i", "clip.wav", "-c:a", "aac", "-f", "adts", "clip.aac"]);
    run(["-i", "clip.wav", "-c:a", "flac", "clip.flac"]);
    run(["-i", "clip.wav", "-c:a", "libopus", "-f", "webm", "clip.webm"]);
    await writeFile(path.join(directory, "clip.amr"), createAmrSilenceBuffer(50));

    // Video with audio track + silent video without audio.
    run([
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:s=64x64:d=2:r=2",
      "-i",
      "clip.wav",
      "-shortest",
      "-c:v",
      "libvpx",
      "-c:a",
      "libopus",
      "video.webm",
    ]);
    run(["-f", "lavfi", "-i", "color=c=red:s=64x64:d=2:r=2", "-c:v", "libvpx", "silent.webm"]);

    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks).toString("latin1");
      const meta = extractFileMeta(body);
      uploads.push({
        path: req.url ?? "",
        body,
        fileName: meta.fileName,
        contentType: meta.contentType,
        language: extractField(body, "language"),
      });
      const callIndex = uploads.length;
      const text = typeof nextTranscript === "string" ? `${nextTranscript} #${callIndex}` : "ok";
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          text,
          ...(nextSegments ? { segments: nextSegments } : {}),
        }),
      );
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
    if (directory) {
      await removeTempDir(directory);
    }
  });

  beforeEach(() => {
    uploads = [];
    nextSegments = undefined;
    nextTranscript = "hello world";
  });

  function createTool(options?: {
    withGateway?: boolean;
    limits?: AudioToolsOptions["limits"];
    onProgress?: () => void;
  }) {
    let handler:
      | ((
          input: { path: string; language?: string },
          context: { notifyProgress?: () => void },
        ) => Promise<{
          content: Array<{ type: string; text?: string }>;
          structuredContent?: Record<string, unknown>;
        }>)
      | null = null;
    registerAudioTools({
      registerTool: (name: BuiltInToolName, _config, fn) => {
        if (name === "transcribe_audio") {
          handler = fn as typeof handler;
        }
      },
      getGateway: () =>
        options?.withGateway === false ? null : { baseUrl: serverUrl, apiKey: "test-gateway-key" },
      resolveCallerCwd: () => directory,
      logger: pino({ level: "silent" }),
      limits: options?.limits,
    });
    expect(handler).not.toBeNull();
    return async (input: { path: string; language?: string }) =>
      handler!(input, { notifyProgress: options?.onProgress });
  }

  it("converts WhatsApp .opus/.ogg, .aac, .flac, .amr, and video tracks while passing native formats directly", async () => {
    const transcribe = createTool();

    for (const file of [
      "clip.opus",
      "clip.ogg",
      "clip.aac",
      "clip.flac",
      "clip.amr",
      "video.webm",
    ]) {
      uploads = [];
      const res = await transcribe({ path: file });
      expect(uploads).toHaveLength(1);
      expect(uploads[0]!.path).toBe("/v1/audio/transcriptions");
      expect(uploads[0]!.fileName).toBe("audio.wav");
      expect(uploads[0]!.contentType).toBe("audio/wav");
      expect(res.structuredContent).toMatchObject({
        duration_seconds: expect.any(Number),
      });
      expect(res.content[0]?.text).toContain("Duration:");
      expect(res.content[0]?.text).toContain("[0.000s] hello world #1");
    }

    for (const [file, expectedName, expectedMime] of [
      ["clip.wav", "audio.wav", "audio/wav"],
      ["clip.mp3", "audio.mp3", "audio/mpeg"],
      ["clip.m4a", "audio.m4a", "audio/mp4"],
      ["clip.webm", "audio.webm", "audio/webm"],
    ] as const) {
      uploads = [];
      await transcribe({ path: file });
      expect(uploads).toHaveLength(1);
      expect(uploads[0]!.fileName).toBe(expectedName);
      expect(uploads[0]!.contentType).toBe(expectedMime);
    }
  });

  it("forwards optional language hints and returns segment start times and duration", async () => {
    nextSegments = [
      { start: 0.25, end: 1.1, text: "hola" },
      { start: 1.2, end: 1.9, text: "mundo" },
    ];
    const transcribe = createTool();

    const withLang = await transcribe({ path: "clip.opus", language: "es" });
    expect(uploads[0]!.language).toBe("es");
    expect(withLang.structuredContent).toEqual({
      duration_seconds: expect.any(Number),
      segments: [
        { start_seconds: 0.25, end_seconds: 1.1, text: "hola" },
        { start_seconds: 1.2, end_seconds: 1.9, text: "mundo" },
      ],
      text: "[0.250s] hola\n[1.200s] mundo",
    });

    uploads = [];
    nextSegments = undefined;
    await transcribe({ path: "clip.mp3" });
    expect(uploads[0]!.language).toBeUndefined();
  });

  it("splits long files by duration and size limits with progress notifications", async () => {
    let progressCount = 0;
    const byDuration = createTool({
      limits: { maxChunkSeconds: 2, maxChunkBytes: 20 * 1024 * 1024 },
      onProgress: () => {
        progressCount += 1;
      },
    });
    const durationResult = await byDuration({ path: "long.wav" });
    expect(uploads).toHaveLength(3);
    expect(progressCount).toBe(3);
    expect(durationResult.structuredContent).toMatchObject({
      duration_seconds: 5,
      segments: [
        { start_seconds: 0, end_seconds: 2, text: "hello world #1" },
        { start_seconds: 2, end_seconds: 4, text: "hello world #2" },
        { start_seconds: 4, end_seconds: 5, text: "hello world #3" },
      ],
    });

    uploads = [];
    progressCount = 0;
    // 24 kHz mono WAV = 48,000 B/s; a 60,000-byte limit forces ~1s WAV chunks over multiple slices.
    const bySize = createTool({
      limits: { maxChunkSeconds: 600, maxChunkBytes: 60_000 },
      onProgress: () => {
        progressCount += 1;
      },
    });
    const sizeResult = await bySize({ path: "long.wav" });
    expect(uploads.length).toBeGreaterThanOrEqual(4);
    expect(progressCount).toBe(uploads.length);
    const segments = sizeResult.structuredContent?.segments as Array<{ start_seconds: number }>;
    expect(segments[0]?.start_seconds).toBe(0);
    expect(segments.at(-1)?.start_seconds).toBeGreaterThanOrEqual(4);
  });

  it("rejects missing files, playlists, silent video without audio, and unconfigured gateways", async () => {
    await writeFile(
      path.join(directory, "playlist.mp3"),
      "#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n",
    );
    await writeFile(path.join(directory, "concat.ogg"), "ffconcat version 1.0\nfile clip.ogg\n");
    const transcribe = createTool();

    await expect(transcribe({ path: "missing.opus" })).rejects.toThrow("Audio not found");
    await expect(transcribe({ path: "playlist.mp3" })).rejects.toThrow("Unsupported audio file");
    await expect(transcribe({ path: "concat.ogg" })).rejects.toThrow("Unsupported audio file");
    await expect(transcribe({ path: "silent.webm" })).rejects.toThrow("Unsupported audio file");

    const unconfigured = createTool({ withGateway: false });
    await expect(unconfigured({ path: "clip.opus" })).rejects.toThrow("CLIProxyAPI is not set up");
  });
});
