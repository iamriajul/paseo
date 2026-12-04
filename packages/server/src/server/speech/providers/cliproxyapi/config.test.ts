import http from "node:http";
import type { AddressInfo } from "node:net";
import pino from "pino";
import { describe, expect, test } from "vitest";

import { resolveSpeechConfig } from "../../speech-config-resolver.js";
import { mergeSpeechSettingsPatch, readSpeechSettings } from "../../speech-settings.js";
import { initializeOpenAiSpeechServices } from "../openai/runtime.js";
import { DEFAULT_CLIPROXYAPI_STT_MODEL, resolveCliProxyApiSttConfig } from "./config.js";

const logger = pino({ level: "silent" });

describe("CLIProxyAPI speech-to-text config and runtime", () => {
  test("resolves gateway credentials, /v1 baseUrl, and default chatgpt-transcribe model", () => {
    const resolved = resolveCliProxyApiSttConfig({
      site: { provider: "cliproxyapi" },
      persisted: {
        agents: {
          cliproxyapi: {
            enabled: true,
            baseUrl: "http://127.0.0.1:8317",
            apiKey: "sk-cpa-secret",
          },
        },
      },
      env: {},
    });

    expect(resolved).toEqual({
      apiKey: "sk-cpa-secret",
      baseUrl: "http://127.0.0.1:8317/v1",
      model: DEFAULT_CLIPROXYAPI_STT_MODEL,
      providerId: "cliproxyapi",
    });
  });

  test("honors custom model and PASEO_CLIPROXYAPI_STT_MODEL env override", () => {
    const withSiteModel = resolveCliProxyApiSttConfig({
      site: { provider: "cliproxyapi", model: "whisper-large-v3" },
      persisted: {
        agents: {
          cliproxyapi: {
            enabled: true,
            baseUrl: "http://127.0.0.1:8317/v1",
            apiKey: "sk-cpa-secret",
          },
        },
      },
      env: {},
    });
    expect(withSiteModel?.model).toBe("whisper-large-v3");
    expect(withSiteModel?.baseUrl).toBe("http://127.0.0.1:8317/v1");

    const withEnvOverride = resolveCliProxyApiSttConfig({
      site: { provider: "cliproxyapi", model: "whisper-large-v3" },
      persisted: {
        agents: {
          cliproxyapi: {
            enabled: true,
            baseUrl: "http://127.0.0.1:8317",
            apiKey: "sk-cpa-secret",
          },
        },
      },
      env: { PASEO_CLIPROXYAPI_STT_MODEL: "gpt-4o-transcribe" },
    });
    expect(withEnvOverride?.model).toBe("gpt-4o-transcribe");
  });

  test("returns undefined when CLIProxyAPI gateway is not configured", () => {
    const resolved = resolveCliProxyApiSttConfig({
      site: { provider: "cliproxyapi" },
      persisted: {},
      env: {},
    });
    expect(resolved).toBeUndefined();
  });

  test("readSpeechSettings and mergeSpeechSettingsPatch support cliproxyapi for STT and reject it for TTS", () => {
    const patched = mergeSpeechSettingsPatch(
      {
        agents: {
          cliproxyapi: {
            enabled: true,
            baseUrl: "http://127.0.0.1:8317",
            apiKey: "sk-cpa",
          },
        },
      },
      {
        dictation: {
          stt: { provider: "cliproxyapi", model: "chatgpt-transcribe", language: "en" },
        },
      },
    );

    expect(patched.features?.dictation?.stt).toEqual({
      provider: "cliproxyapi",
      model: "chatgpt-transcribe",
      language: "en",
    });

    const read = readSpeechSettings(patched, {});
    expect(read.features.dictation.stt).toEqual({
      provider: "cliproxyapi",
      model: "chatgpt-transcribe",
      language: "en",
      gatewayConfigured: true,
    });

    const unconfiguredRead = readSpeechSettings(
      { features: { dictation: { stt: { provider: "cliproxyapi" } } } },
      {},
    );
    expect(unconfiguredRead.features.dictation.stt).toMatchObject({
      provider: "cliproxyapi",
      gatewayConfigured: false,
    });

    expect(() =>
      mergeSpeechSettingsPatch({}, { voiceMode: { tts: { provider: "cliproxyapi" } } }),
    ).toThrow();
  });

  test("transcribes dictation audio against a local /v1/audio/transcriptions endpoint", async () => {
    let seenAuth = "";
    let seenPath = "";
    let seenBody = "";

    const server = http.createServer(async (req, res) => {
      seenAuth = req.headers.authorization ?? "";
      seenPath = req.url ?? "";
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk));
      }
      seenBody = Buffer.concat(chunks).toString("latin1");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ text: "hello from cliproxyapi" }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      const persisted = {
        agents: {
          cliproxyapi: {
            enabled: true,
            baseUrl: `http://127.0.0.1:${port}`,
            apiKey: "sk-cpa-live-test",
          },
        },
        features: {
          dictation: {
            enabled: true,
            stt: { provider: "cliproxyapi" as const },
          },
        },
      };

      const resolved = resolveSpeechConfig({
        paseoHome: "/tmp/paseo-test",
        env: {},
        persisted,
      });

      const services = initializeOpenAiSpeechServices({
        providers: resolved.speech.providers,
        openaiConfig: resolved.openai,
        existing: {
          turnDetectionService: null,
          sttService: null,
          ttsService: null,
          dictationSttService: null,
        },
        logger,
      });

      expect(services.dictationSttService?.id).toBe("cliproxyapi");
      const session = services.dictationSttService!.createSession({ logger, language: "en" });
      await session.connect();

      const transcriptPromise = new Promise<string>((resolve, reject) => {
        session.on("transcript", (event) => resolve(event.transcript));
        session.on("error", reject);
      });

      session.appendPcm16(Buffer.alloc(4800));
      session.commit();

      const transcript = await transcriptPromise;
      session.close();

      expect(transcript).toBe("hello from cliproxyapi");
      expect(seenPath).toBe("/v1/audio/transcriptions");
      expect(seenAuth).toBe("Bearer sk-cpa-live-test");
      expect(seenBody).toContain('name="model"');
      expect(seenBody).toContain("chatgpt-transcribe");
      expect(seenBody).toContain('name="file"');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
