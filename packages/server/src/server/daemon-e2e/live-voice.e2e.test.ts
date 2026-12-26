import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, test, vi } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import {
  DEFAULT_LOCAL_STT_MODEL,
  DEFAULT_LOCAL_TTS_MODEL,
} from "../speech/providers/local/models.js";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { FakeLiveGateway, tone } from "../test-utils/fake-live-gateway.js";

const TIMEOUT = { timeout: 15_000, interval: 20 };
const off = { provider: "local", explicit: false, enabled: false } as const;

let gateway: FakeLiveGateway | null = null;
let context: DaemonTestContext | null = null;
let modelsDir: string | null = null;
afterEach(async () => {
  await context?.cleanup();
  await gateway?.close();
  if (modelsDir) await removeTempDir(modelsDir);
  context = null;
  gateway = null;
  modelsDir = null;
});

test("a spoken request reaches the agent, and its answer goes back to the caller", async () => {
  gateway = new FakeLiveGateway();
  const live = gateway;
  context = await createDaemonTestContext({
    speech: {
      providers: { dictationStt: off, voiceTurnDetection: off, voiceStt: off, voiceTts: off },
      liveVoice: {
        gateway: { baseUrl: await live.listen(), apiKey: "test-key" },
        restAfterMs: null,
      },
    },
  });
  const { client } = context;
  const agent = await client.createAgent({
    provider: "codex",
    cwd: context.daemon.config.paseoHome,
    title: "Live voice",
  });
  const received: SessionOutboundMessage[] = [];
  client.on("audio_output", (message) => received.push(message));

  await expect(client.setVoiceMode(true, agent.id)).resolves.toMatchObject({
    accepted: true,
    enabled: true,
    agentId: agent.id,
  });
  await expect(client.setVoiceMode(true, agent.id)).resolves.toMatchObject({ accepted: true });
  expect(live.liveSessions).toHaveLength(1);

  for (let i = 0; i < 5; i += 1) {
    await client.sendVoiceAudioChunk(
      tone(100, 16000).toString("base64"),
      "audio/pcm;rate=16000;bits=16",
    );
  }
  await vi.waitFor(() => expect(live.heardPeak).toBeGreaterThan(6000), TIMEOUT);

  live.send({
    type: "delegation.created",
    item: { id: "item_1", content: [{ type: "input_text", text: "Respond with exactly: ready" }] },
  });
  await vi.waitFor(() => expect(live.ofType("delegation.context.append")).toHaveLength(1), TIMEOUT);
  const [answer] = live.ofType("delegation.context.append");
  expect(answer).toMatchObject({ delegation_item_id: "item_1", channel: "speakable" });

  // The fake agent answers with the word it was asked for, so the request arrived as it was said.
  expect(answer.content).toEqual([{ type: "input_text", text: "[AGENT] ready" }]);

  live.send({ type: "session.output_audio.delta", delta: tone(100, 24000).toString("base64") });
  await vi.waitFor(() => expect(received.length).toBeGreaterThan(0), TIMEOUT);

  await expect(client.setVoiceMode(false)).resolves.toMatchObject({ enabled: false });
  await vi.waitFor(() => expect(live.ofType("session.close")).toHaveLength(1), TIMEOUT);
}, 60_000);

test("a quiet call is closed, and real speech opens it again and is heard", async () => {
  gateway = new FakeLiveGateway();
  const live = gateway;
  modelsDir = await createTempDir("paseo-live-voice-");
  context = await createDaemonTestContext({
    speech: {
      providers: {
        dictationStt: off,
        voiceTurnDetection: { provider: "local", explicit: false, enabled: true },
        voiceStt: off,
        voiceTts: off,
      },
      local: {
        modelsDir,
        models: {
          dictationStt: DEFAULT_LOCAL_STT_MODEL,
          voiceStt: DEFAULT_LOCAL_STT_MODEL,
          voiceTts: DEFAULT_LOCAL_TTS_MODEL,
        },
      },
      liveVoice: {
        gateway: { baseUrl: await live.listen(), apiKey: "test-key" },
        restAfterMs: 1500,
      },
    },
  });
  const { client } = context;
  const agent = await client.createAgent({
    provider: "codex",
    cwd: context.daemon.config.paseoHome,
    title: "Live voice",
  });
  const resting: boolean[] = [];
  client.on("voice_input_state", (message) => {
    if (message.type === "voice_input_state") resting.push(message.payload.isResting ?? false);
  });
  await client.setVoiceMode(true, agent.id);
  // No microphone audio at all, as when it is muted.
  await vi.waitFor(() => expect(resting).toEqual([true]), TIMEOUT);
  await vi.waitFor(() => expect(live.ofType("session.close")).toHaveLength(1), TIMEOUT);
  expect(live.liveSessions).toHaveLength(1);
  live.heardPeak = 0;

  const recording = await readFile(
    new URL("../../../../app/e2e/support/fixtures/recording.wav", import.meta.url),
  );
  const pcm = recording.subarray(recording.indexOf("data") + 8);
  const chunkBytes = 32 * 85;
  for (let offset = 0; offset < pcm.length; offset += chunkBytes) {
    const chunk = pcm.subarray(offset, offset + chunkBytes);
    await client.sendVoiceAudioChunk(chunk.toString("base64"), "audio/pcm;rate=16000;bits=16");
    await delay(85);
  }
  await vi.waitFor(() => expect(live.liveSessions).toHaveLength(2), TIMEOUT);
  expect(resting.slice(0, 2)).toEqual([true, false]);
  // The recording is quiet: its loudest sample is 423.
  await vi.waitFor(() => expect(live.heardPeak).toBeGreaterThan(350), TIMEOUT);
}, 60_000);
