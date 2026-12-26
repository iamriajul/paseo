import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import type { SessionOutboundMessage } from "../messages.js";
import { FakeLiveGateway, peak, tone, type GatewayEvent } from "../test-utils/fake-live-gateway.js";
import { LiveVoiceConversation } from "./live-voice-conversation.js";
import { LIVE_AUDIO_FORMAT } from "./reply-audio.js";

const API_KEY = "test-key";
const TIMEOUT = { timeout: 10_000, interval: 10 };

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function createConversation(configure: (gateway: FakeLiveGateway) => void = () => {}) {
  const gateway = new FakeLiveGateway();
  configure(gateway);
  const baseUrl = await gateway.listen();
  cleanups.push(() => gateway.close());
  const emitted: SessionOutboundMessage[] = [];
  const sent: string[] = [];
  let agentEvent: (event: AgentStreamEvent) => void = () => {};
  let lastMessage: string | null = "Earlier work.";
  let sendError: string | null = null;
  const logged: Array<Record<string, unknown>> = [];
  const onEnded = vi.fn();
  const conversation = new LiveVoiceConversation({
    onEnded,
    reconnectBudgetMs: 0,
    agent: { id: "agent-1", title: "Fix login", cwd: "/repo" },
    gateway: { baseUrl, apiKey: API_KEY },
    logger: pino(
      { level: "info" },
      { write: (line: string) => void logged.push(JSON.parse(line)) },
    ),
    host: {
      emit: (message) => emitted.push(message),
      sendLiveSpokenInput: async (_agentId, text) => {
        sent.push(text);
        return sendError;
      },
      observeAgent: (_agentId, listener) => {
        agentEvent = listener;
        return () => {
          agentEvent = () => {};
        };
      },
      getLastAssistantMessage: async () => lastMessage,
    },
  });
  cleanups.push(() => conversation.stop());
  return {
    gateway,
    conversation,
    onEnded,
    log: (message: string) => logged.find((line) => line.msg === message),
    emitted,
    sent,
    refuseRequests: (error: string) => {
      sendError = error;
    },
    agentFinished: (text: string, extra: { nextTurnPending?: boolean } = {}) => {
      lastMessage = text;
      agentEvent({ type: "turn_completed", provider: "codex", turnId: "turn-1", ...extra });
    },
    agentEvent: (event: AgentStreamEvent) => agentEvent(event),
    audio: () =>
      emitted.flatMap((message) => (message.type === "audio_output" ? [message.payload] : [])),
    speaking: () =>
      emitted.flatMap((message) =>
        message.type === "voice_input_state" ? [message.payload.isSpeaking] : [],
      ),
  };
}

function appended(event: GatewayEvent): string {
  return (event.content as Array<{ text: string }>).map((part) => part.text).join("");
}

function microphonePeak(event: GatewayEvent): number {
  return peak(Buffer.from(event.audio as string, "base64"));
}

function delegate(gateway: FakeLiveGateway, id: string, text: string): void {
  gateway.send({
    type: "delegation.created",
    item: { id, content: [{ type: "input_text", text }] },
  });
}

describe("GPT Live", () => {
  test("carries the microphone to the model and the model's voice to the app", async () => {
    const { gateway, conversation, audio } = await createConversation();
    await conversation.start();

    expect(gateway.channelPath).toBe("/v1/live/rtc_1");
    expect([...gateway.authorizations]).toEqual([`Bearer ${API_KEY}`]);
    const microphone = setInterval(
      () =>
        conversation.hear({
          base64: tone(80, 16000).toString("base64"),
          format: "audio/pcm;rate=16000;bits=16",
        }),
      80,
    );
    try {
      await vi.waitFor(() => expect(gateway.heardPeak).toBeGreaterThan(6000), TIMEOUT);
    } finally {
      clearInterval(microphone);
    }

    const silence = Buffer.alloc(4800).toString("base64");
    const voice = tone(100, 24000).toString("base64");
    for (const delta of [silence, voice, voice, ...Array<string>(8).fill(silence), voice]) {
      gateway.send({ type: "session.output_audio.delta", delta });
    }
    await vi.waitFor(() => expect(audio().at(-1)?.isLastChunk).toBe(true), TIMEOUT);
    const [first, second] = Object.values(Object.groupBy(audio(), (chunk) => chunk.groupId ?? ""));
    // The opening silence is dropped, and a pause ends the reply.
    expect(first?.map((chunk) => chunk.chunkIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(first?.[0]).toMatchObject({
      audio: voice,
      format: LIVE_AUDIO_FORMAT,
      isVoiceMode: true,
    });
    expect(first?.at(-1)?.isLastChunk).toBe(true);
    expect(second?.[0]).toMatchObject({ audio: voice, chunkIndex: 0 });
  });

  test("hands a request to the agent and speaks its final message", async () => {
    const { gateway, conversation, sent, agentFinished } = await createConversation();
    await conversation.start();

    delegate(gateway, "item_1", "Run the login tests");
    await vi.waitFor(() => expect(sent).toEqual(["Run the login tests"]), TIMEOUT);
    agentFinished("replaced", { nextTurnPending: true });
    agentFinished("All 12 login tests pass.");

    await vi.waitFor(
      () => expect(gateway.ofType("delegation.context.append")).toHaveLength(1),
      TIMEOUT,
    );
    const appends = gateway.ofType("delegation.context.append");
    expect(appends).toHaveLength(1);
    expect(appends[0]).toMatchObject({ delegation_item_id: "item_1", channel: "speakable" });
    expect(appended(appends[0])).toBe("[AGENT] All 12 login tests pass.");
    // GPT Live answers this with an error, and speaks without it.
    expect(gateway.ofType("response.create")).toEqual([]);
  });

  test("splits a long result into pieces the model accepts without breaking characters", async () => {
    const { gateway, conversation, agentFinished } = await createConversation();
    await conversation.start();
    const result = "পরীক্ষা ✅ ".repeat(80).trim();
    agentFinished(result);
    const pieces: string[] = [];
    await vi.waitFor(() => {
      pieces.splice(0, Infinity, ...gateway.ofType("session.context.append").map(appended));
      expect(pieces.join("")).toBe(`[AGENT] ${result}`);
    }, TIMEOUT);
    expect(pieces.length).toBeGreaterThan(1);
    expect(Math.max(...pieces.map((piece) => Buffer.byteLength(piece)))).toBeLessThanOrEqual(500);
  });

  test("shows when the person is speaking", async () => {
    const { gateway, conversation, speaking } = await createConversation();
    await conversation.start();
    gateway.send({ type: "turn.created", turn: { id: "t1", role: "user" } });
    gateway.send({ type: "input_transcript.added", turn_id: "t1", item: { text: "Wait" } });
    gateway.send({ type: "turn.done", turn: { id: "t1", role: "user" } });
    gateway.send({ type: "input_transcript.added", turn_id: "t1", item: { text: "." } });
    gateway.send({ type: "turn.created", turn: { id: "t2", role: "user" } });
    await vi.waitFor(() => expect(speaking()).toEqual([true, false, true]), TIMEOUT);
  });

  test("says when the agent needs an approval or could not start", async () => {
    const { gateway, conversation, agentEvent, refuseRequests } = await createConversation();
    await conversation.start();
    agentEvent({
      type: "permission_requested",
      provider: "codex",
      request: { id: "p1", provider: "codex", name: "Bash", kind: "tool", title: "git push" },
    });
    await vi.waitFor(
      () =>
        expect(gateway.ofType("session.context.append").map(appended)).toEqual([
          "[AGENT] An approval is needed in the app before the work can go on: git push",
        ]),
      TIMEOUT,
    );
    refuseRequests("Provider is not signed in");
    delegate(gateway, "item_2", "Fix it");
    await vi.waitFor(
      () =>
        expect(gateway.ofType("delegation.context.append").map(appended)).toEqual([
          "[AGENT] The request could not be started: Provider is not signed in",
        ]),
      TIMEOUT,
    );
  });

  test("opens a dropped call again with the conversation so far", async () => {
    const { gateway, conversation } = await createConversation();
    await conversation.start();
    gateway.send({ type: "turn.done", turn: { id: "t1", role: "user", transcript: "Hello" } });
    gateway.send({ type: "turn.done", turn: { id: "t2", role: "assistant", transcript: "Hi!" } });
    gateway.send({ type: "session.closed" });
    await vi.waitFor(() => expect(gateway.channelPath).toBe("/v1/live/rtc_2"), TIMEOUT);
    expect(gateway.liveSessions[1]).toMatchObject({
      initial_items: [
        { role: "developer" },
        { role: "user", content: [{ type: "input_text", text: "Hello" }] },
        { role: "assistant", content: [{ type: "output_text", text: "Hi!" }] },
      ],
    });
  });

  test("ends when the call cannot be opened again, and lets go of the agent", async () => {
    const { gateway, conversation, emitted, onEnded, agentFinished } = await createConversation();
    await conversation.start();
    gateway.liveAnswers = ["broken"];
    gateway.realtime = false;
    gateway.send({ type: "session.closed" });

    await vi.waitFor(() => expect(onEnded).toHaveBeenCalledTimes(1), TIMEOUT);
    expect(emitted.at(-1)).toMatchObject({
      type: "activity_log",
      payload: { type: "error", metadata: { liveVoiceEnded: true, voiceAbortFailed: true } },
    });
    const before = emitted.length;
    agentFinished("Too late.");
    conversation.hear({ base64: tone(20, 16000).toString("base64"), format: "audio/pcm" });
    expect(emitted).toHaveLength(before);
  });

  test("logs what a call used of the plan when it is closed", async () => {
    const { gateway, conversation, log, onEnded } = await createConversation();
    await conversation.start();
    await conversation.stop();
    expect(gateway.ofType("session.close")).toHaveLength(1);
    expect(log("Live voice call usage")).toMatchObject({
      level: 30,
      audioDurationMs: 4000,
    });
    expect(onEnded).not.toHaveBeenCalled();
  });

  test("logs why the Gateway closed the channel", async () => {
    const { gateway, conversation, log } = await createConversation();
    await conversation.start();
    gateway.channel?.close(1011, "relay closed");
    await vi.waitFor(
      () =>
        expect(log("Live voice call dropped")).toMatchObject({
          reason: "closed with code 1011: relay closed",
        }),
      TIMEOUT,
    );
  });

  test("tries the next ChatGPT sign-in when one has used up its voice", async () => {
    const { gateway, conversation } = await createConversation((fake) => {
      fake.liveAnswers = ["used-up", "used-up", "answer"];
    });
    await conversation.start();
    expect(gateway.channelPath).toBe("/v1/live/rtc_3");
  });
});

describe("GPT Realtime", () => {
  test("takes over when GPT Live is used up, and works with the agent the same way", async () => {
    const { gateway, conversation, sent, agentFinished, audio, speaking } =
      await createConversation((fake) => {
        fake.liveAnswers = ["used-up", "used-up", "used-up"];
      });
    await conversation.start();
    expect(gateway.channelPath).toBe("/v1/realtime?model=gpt-realtime-2.1");

    conversation.hear({
      base64: tone(200, 16000).toString("base64"),
      format: "audio/pcm;rate=16000",
    });
    await vi.waitFor(() => {
      const heard = gateway.ofType("input_audio_buffer.append").map(microphonePeak);
      expect(Math.max(0, ...heard)).toBeGreaterThan(8000);
      // Silence keeps flowing, or the model never hears the person stop.
      expect(heard.at(-1)).toBe(0);
    }, TIMEOUT);

    gateway.send({
      type: "response.function_call_arguments.done",
      call_id: "call_1",
      name: "ask_agent",
      arguments: '{"request":"Open the pull request"}',
    });
    await vi.waitFor(() => expect(sent).toEqual(["Open the pull request"]), TIMEOUT);
    agentFinished("The pull request is open.");
    await vi.waitFor(() => expect(gateway.ofType("response.create")).toHaveLength(1), TIMEOUT);
    expect(gateway.ofType("conversation.item.create").map((event) => event.item)).toMatchObject([
      { type: "function_call_output", call_id: "call_1" },
      { type: "message", content: [{ text: "[AGENT] The pull request is open." }] },
    ]);

    // Ten seconds of speech arrive at once; the person cuts in after a moment.
    gateway.send({ type: "response.created" });
    gateway.send({
      type: "response.output_audio.delta",
      item_id: "msg_1",
      delta: tone(10_000, 24000).toString("base64"),
    });
    await vi.waitFor(() => expect(audio().length).toBeGreaterThan(0), TIMEOUT);
    gateway.send({ type: "input_audio_buffer.speech_started" });
    await vi.waitFor(() => expect(speaking()).toEqual([true]), TIMEOUT);
    await vi.waitFor(
      () => expect(gateway.ofType("conversation.item.truncate")).toHaveLength(1),
      TIMEOUT,
    );
    const [cut] = gateway.ofType("conversation.item.truncate");
    expect(cut).toMatchObject({ item_id: "msg_1", content_index: 0 });
    expect(cut.audio_end_ms).toBeLessThan(9000);
  });

  test("waits for the person to finish before speaking a result", async () => {
    const { gateway, conversation, agentFinished, speaking } = await createConversation((fake) => {
      fake.liveAnswers = ["broken"];
    });
    await conversation.start();
    gateway.send({ type: "input_audio_buffer.speech_started" });
    await vi.waitFor(() => expect(speaking()).toEqual([true]), TIMEOUT);
    agentFinished("Done.");
    await vi.waitFor(
      () => expect(gateway.ofType("conversation.item.create")).toHaveLength(1),
      TIMEOUT,
    );
    gateway.send({ type: "input_audio_buffer.speech_stopped" });
    await vi.waitFor(() => expect(speaking()).toEqual([true, false]), TIMEOUT);
    expect(gateway.ofType("response.create")).toHaveLength(0);
    await vi.waitFor(() => expect(gateway.ofType("response.create")).toHaveLength(1), TIMEOUT);
  });

  test("reports the plan's own words when no live voice is left", async () => {
    const { conversation } = await createConversation((fake) => {
      fake.liveAnswers = ["used-up", "used-up", "used-up"];
      fake.realtime = false;
    });
    await expect(conversation.start()).rejects.toThrow("Voice is back at 5 PM.");
  });
});
