import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import type { SessionOutboundMessage } from "../messages.js";
import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../speech/turn-detection-provider.js";
import type { LiveCall, OpenLiveCallOptions } from "./live-call.js";
import { LiveVoiceConversation } from "./live-voice-conversation.js";

const CHUNK_MS = 100;
const QUIET = 0;
const REST_AFTER_MS = 30_000;
const OPENING_MS = 3000;

/** A call that takes as long to open as the real one, and writes down what reaches the model. */
class FakeCall implements LiveCall {
  readonly model = "fake";
  readonly heard: number[] = [];
  readonly replayed: number[] = [];
  readonly said: Array<{ text: string; requestId?: string }> = [];
  readonly notes: string[] = [];
  closed = false;
  behind = false;

  constructor(readonly options: OpenLiveCallOptions) {}

  hear(pcm: Buffer): void {
    append(this.heard, levels(pcm));
  }
  replay(pcm: Buffer): void {
    this.behind = true;
    append(this.replayed, levels(pcm));
  }
  isBehind(): boolean {
    return this.behind;
  }
  say(text: string, requestId?: string): void {
    this.said.push({ text, ...(requestId ? { requestId } : {}) });
  }
  note(text: string): void {
    this.notes.push(text);
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

/** Each chunk of the fake microphone is one constant level, so order and gaps can be read back. */
function levels(pcm: Buffer): number[] {
  const found: number[] = [];
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const level = pcm.readInt16LE(i);
    if (found.at(-1) !== level) found.push(level);
  }
  return found;
}

function append(all: number[], next: number[]): void {
  all.push(...(all.at(-1) === next[0] ? next.slice(1) : next));
}

/** Calls any level above `QUIET` speech, and confirms it on the third chunk, as a real one lags. */
class FakeDetector extends EventEmitter implements TurnDetectionProvider, TurnDetectionSession {
  readonly id = "fake";
  readonly requiredSampleRate = 24_000;
  fails = false;
  opened = 0;
  open = 0;
  private loudChunks = 0;

  createSession(): TurnDetectionSession {
    this.removeAllListeners();
    this.loudChunks = 0;
    this.opened += 1;
    this.open += 1;
    return this;
  }
  async connect(): Promise<void> {
    if (this.fails) throw new Error("no native module");
  }
  appendPcm16(pcm: Buffer): void {
    const isLoud = levels(pcm).some((level) => level !== QUIET);
    if (!isLoud && this.loudChunks >= 3) this.emit("speech_stopped");
    this.loudChunks = isLoud ? this.loudChunks + 1 : 0;
    if (this.loudChunks === 3) this.emit("speech_started");
  }
  flush(): void {}
  reset(): void {
    this.loudChunks = 0;
  }
  close(): void {
    this.open -= 1;
  }
}

let conversation: LiveVoiceConversation;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(async () => {
  await conversation.stop();
  vi.useRealTimers();
});

async function start(
  options: { restAfterMs?: number | null; detector?: FakeDetector | null } = {},
) {
  const calls: FakeCall[] = [];
  const emitted: SessionOutboundMessage[] = [];
  const logged: Array<Record<string, unknown>> = [];
  const onEnded = vi.fn();
  const settings = {
    restAfterMs: options.restAfterMs === undefined ? REST_AFTER_MS : options.restAfterMs,
    detector: options.detector === undefined ? new FakeDetector() : options.detector,
  };
  let agentEvent: (event: AgentStreamEvent) => void = () => {};
  let lastMessage = "";
  conversation = new LiveVoiceConversation({
    agent: { id: "agent-1", title: "Fix login", cwd: "/repo" },
    gateway: { baseUrl: "http://127.0.0.1:1", apiKey: "key" },
    logger: pino(
      { level: "info" },
      { write: (line: string) => void logged.push(JSON.parse(line)) },
    ),
    onEnded,
    models: [
      async (callOptions) => {
        await new Promise((resolve) => setTimeout(resolve, OPENING_MS));
        const call = new FakeCall(callOptions);
        calls.push(call);
        return call;
      },
    ],
    restAfterMs: () => settings.restAfterMs,
    turnDetection: () => settings.detector,
    host: {
      emit: (message) => emitted.push(message),
      sendLiveSpokenInput: async () => null,
      observeAgent: (_agentId, listener) => {
        agentEvent = listener;
        return () => {
          agentEvent = () => {};
        };
      },
      getLastAssistantMessage: async () => lastMessage,
    },
  });
  const starting = conversation.start();
  await vi.advanceTimersByTimeAsync(OPENING_MS);
  await starting;

  const speak = async (...chunkLevels: number[]) => {
    for (const level of chunkLevels) {
      const pcm = Buffer.alloc(24 * CHUNK_MS * 2);
      for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(level, i);
      conversation.hear({ base64: pcm.toString("base64"), format: "audio/pcm;rate=24000" });
      await vi.advanceTimersByTimeAsync(CHUNK_MS);
    }
  };
  return {
    calls,
    settings,
    onEnded,
    speak,
    quiet: (ms: number) => speak(...Array<number>(ms / CHUNK_MS).fill(QUIET)),
    logs: (message: string) => logged.filter((line) => line.msg === message),
    agentEvent: (event: AgentStreamEvent) => agentEvent(event),
    agentFinished: (text: string) => {
      lastMessage = text;
      agentEvent({ type: "turn_completed", provider: "codex", turnId: "turn-1" });
    },
    inputStates: () =>
      emitted.flatMap((message) => (message.type === "voice_input_state" ? [message.payload] : [])),
  };
}

test("a call in which nobody speaks is closed, and the app is told", async () => {
  const { calls, quiet, inputStates, onEnded, logs } = await start();
  await quiet(29_000);
  expect(calls[0].closed).toBe(false);
  await quiet(1500);
  expect(calls[0].closed).toBe(true);
  expect(inputStates()).toEqual([{ isSpeaking: false, isResting: true }]);
  expect(logs("Live voice call resting: nobody is speaking")).toMatchObject([
    { level: 30, callMs: 30_000 },
  ]);

  // Silence does not bring it back, and it does not count as a drop.
  await quiet(120_000);
  expect(calls).toHaveLength(1);
  expect(onEnded).not.toHaveBeenCalled();
});

test("speech opens the call again and reaches the model whole and in order", async () => {
  const { calls, quiet, speak, inputStates, logs } = await start();
  calls[0].options.events.said({ role: "user", text: "Hello" });
  await quiet(31_000);

  // Two seconds are spoken while the call opens, and one more once it is open.
  await speak(...Array.from({ length: 20 }, (_, i) => i + 1));
  expect(inputStates().at(-1)).toEqual({ isSpeaking: false });
  expect(calls).toHaveLength(1);
  await speak(...Array.from({ length: 20 }, (_, i) => i + 21));

  expect(calls).toHaveLength(2);
  expect(calls[1].options.history).toEqual([{ role: "user", text: "Hello" }]);
  // Starts in the silence just before the first word.
  expect(calls[1].replayed).toEqual(Array.from({ length: 41 }, (_, i) => i));
  expect(calls[1].heard).toEqual([]);
  expect(logs("Live voice call waking")).toMatchObject([{ reason: "speech", restedMs: 1200 }]);
});

test("the microphone goes straight to the model once the held speech has played", async () => {
  const { calls, quiet, speak } = await start();
  await quiet(31_000);
  await speak(...Array.from({ length: 35 }, (_, i) => i + 1));
  const [, call] = calls;
  await quiet(500);
  const replayed = call.replayed.length;
  call.behind = false;
  await speak(50, 51);
  expect(call.replayed).toHaveLength(replayed);
  expect(call.heard.slice(-2)).toEqual([50, 51]);
});

test("noise that wakes the call lets it rest again after the usual time", async () => {
  const { calls, quiet, speak, inputStates } = await start();
  await quiet(31_000);
  await speak(7, 7, 7);
  await quiet(4000);
  expect(calls).toHaveLength(2);
  calls[1].behind = false;
  await quiet(31_000);
  expect(calls[1].closed).toBe(true);
  expect(inputStates().map((state) => state.isResting ?? false)).toEqual([true, false, true]);
});

test("a word that starts as the call is about to rest keeps it open", async () => {
  const { calls, quiet, speak } = await start();
  await quiet(29_500);
  await speak(5, 5, 5);
  await quiet(20_000);
  expect(calls[0].closed).toBe(false);
  expect(calls[0].heard).toEqual([QUIET, 5, QUIET]);
});

test("a result of the agent opens the call, and progress does not", async () => {
  const { calls, quiet, agentEvent, agentFinished } = await start();
  calls[0].options.events.handedOver({ id: "item_1", text: "Run the tests" });
  await quiet(31_000);
  expect(calls[0].closed).toBe(true);

  agentEvent({
    type: "timeline",
    provider: "codex",
    item: {
      type: "tool_call",
      callId: "c1",
      name: "Bash",
      status: "running",
      error: null,
      detail: { type: "unknown", input: null, output: null },
    },
  });
  await quiet(OPENING_MS + 1000);
  expect(calls).toHaveLength(1);

  agentFinished("All tests pass.");
  await vi.advanceTimersByTimeAsync(1000);
  // Arrives while the call is still opening.
  conversation.say("And one more thing.");
  await vi.advanceTimersByTimeAsync(OPENING_MS);
  // The request belongs to the closed call, so the new one is not given its id.
  expect(calls[1].said).toEqual([
    { text: "[AGENT] All tests pass." },
    { text: "[AGENT] And one more thing." },
  ]);
});

test("a microphone that sends nothing rests too, and one short word with push-to-talk wakes it", async () => {
  const { calls, speak } = await start();
  await vi.advanceTimersByTimeAsync(31_000);
  expect(calls[0].closed).toBe(true);
  await speak(1, 2, 3);
  conversation.hear({ base64: "", format: "audio/pcm;rate=24000" });
  await vi.advanceTimersByTimeAsync(OPENING_MS);
  expect(calls[1].replayed).toEqual([1, 2, 3]);
});

test("a reply that is still playing, or a turn that is still open, is not silence", async () => {
  const { calls, quiet } = await start();
  const { events } = calls[0].options;
  // Forty seconds of speech arrive at once, as GPT Realtime sends them.
  events.audio(Buffer.alloc(40 * 48_000, 0x20));
  await quiet(65_000);
  expect(calls[0].closed).toBe(false);
  events.userSpeaking(true);
  await quiet(60_000);
  expect(calls[0].closed).toBe(false);
  events.userSpeaking(false);
  await quiet(31_000);
  expect(calls[0].closed).toBe(true);
});

test("turning voice mode off while the call opens leaves no call and no listener behind", async () => {
  const detector = new FakeDetector();
  const { calls, quiet, speak, onEnded } = await start({ detector });
  await quiet(31_000);
  await speak(1, 2, 3, 4);
  await conversation.stop();
  await vi.advanceTimersByTimeAsync(OPENING_MS);
  expect(calls).toHaveLength(2);
  expect(calls.every((call) => call.closed)).toBe(true);
  expect(detector.open).toBe(0);
  expect(onEnded).not.toHaveBeenCalled();
});

test.each([
  [
    "is missing",
    null,
    "Speech detection is not available on this host, so the quiet voice call stays open",
  ],
  [
    "cannot start",
    Object.assign(new FakeDetector(), { fails: true }),
    "Speech detection failed, so the voice call stays open",
  ],
])(
  "the call stays open when the detector %s, and the log says so",
  async (_name, detector, message) => {
    const { calls, quiet, logs } = await start({ detector });
    await quiet(90_000);
    expect(calls).toHaveLength(1);
    expect(calls[0].closed).toBe(false);
    expect(logs(message)).toHaveLength(1);
  },
);

test("a detector that breaks while the call rests opens it again, for good", async () => {
  const detector = new FakeDetector();
  const { calls, quiet, inputStates } = await start({ detector });
  await quiet(31_000);
  detector.emit("error", new Error("worker exited"));
  await quiet(OPENING_MS + 90_000);
  expect(calls).toHaveLength(2);
  expect(calls[1].closed).toBe(false);
  expect(inputStates().at(-1)).toEqual({ isSpeaking: false });
});

test("a detector replaced by a settings change is followed", async () => {
  const { calls, quiet, speak, settings } = await start();
  await quiet(31_000);
  settings.detector = new FakeDetector();
  await quiet(200);
  await speak(1, 2, 3);
  await vi.advanceTimersByTimeAsync(OPENING_MS);
  expect(calls[1].replayed).toEqual([0, 1, 2, 3]);
});

test("a call set to never rest stays open and starts no detector", async () => {
  const detector = new FakeDetector();
  const { calls, quiet } = await start({ restAfterMs: null, detector });
  await quiet(600_000);
  expect(calls[0].closed).toBe(false);
  expect(detector.opened).toBe(0);
});

test("an app that connects again hears that the call is resting", async () => {
  const { quiet, inputStates } = await start();
  conversation.announceRest();
  expect(inputStates()).toEqual([]);
  await quiet(31_000);
  conversation.announceRest();
  expect(inputStates()).toEqual([
    { isSpeaking: false, isResting: true },
    { isSpeaking: false, isResting: true },
  ]);
});

test.each([
  ["never", null],
  ["five minutes", 300_000],
])(
  "a quiet call set from %s to a shorter time rests without anyone speaking",
  async (_name, before) => {
    const { calls, settings } = await start({ restAfterMs: before });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls[0].closed).toBe(false);
    settings.restAfterMs = REST_AFTER_MS;
    await vi.advanceTimersByTimeAsync(12_000);
    expect(calls[0].closed).toBe(true);
  },
);
