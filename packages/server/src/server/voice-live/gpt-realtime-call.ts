import { z } from "zod";
import {
  LIVE_SAMPLE_RATE,
  type HandOverTool,
  type LiveCall,
  type OpenLiveCallOptions,
  type SpokenTurn,
} from "./live-call.js";
import {
  openLiveSocket,
  toSocketUrl,
  type LiveSocket,
  type LiveSocketEvent,
} from "./live-socket.js";
import { MicrophoneClock } from "./microphone-clock.js";
import { ReplyPrompter } from "./reply-prompter.js";

export const GPT_REALTIME_MODEL = "gpt-realtime-2.1";
const VOICE = "marin";
const START_TIMEOUT_MS = 15_000;
const FRAMES_PER_APPEND = 5;
const BYTES_PER_MS = (LIVE_SAMPLE_RATE * 2) / 1000;
const ASK_AGENT_TOOL = "ask_agent";

const AudioEventSchema = z.object({ item_id: z.string(), delta: z.string().min(1) });
const TranscriptEventSchema = z.object({ transcript: z.string() });
const ToolCallEventSchema = z.object({
  call_id: z.string().min(1),
  name: z.string(),
  arguments: z.string(),
});
const AskAgentSchema = z.object({ request: z.string() });
const ErrorEventSchema = z.object({
  error: z.object({ code: z.string().nullish(), message: z.string().nullish() }),
});

const ASK_AGENT: HandOverTool = {
  description:
    "Hand a request to the coding agent. It returns at once; the agent's result arrives later as a message that starts with [AGENT].",
  requestDescription: "What the user wants, complete and in their own words.",
  accepted: "Started. The result will follow.",
};

function toSession(instructions: string, handOver: HandOverTool) {
  const format = { type: "audio/pcm", rate: LIVE_SAMPLE_RATE };
  return {
    type: "realtime",
    instructions,
    output_modalities: ["audio"],
    audio: {
      input: {
        format,
        transcription: { model: "gpt-4o-mini-transcribe" },
        // Left on its default, it waited over four seconds after a finished sentence.
        turn_detection: {
          type: "semantic_vad",
          eagerness: "high",
          create_response: true,
          interrupt_response: true,
        },
      },
      output: { format, voice: VOICE },
    },
    tools: [
      {
        type: "function",
        name: ASK_AGENT_TOOL,
        description: handOver.description,
        parameters: {
          type: "object",
          properties: {
            request: { type: "string", description: handOver.requestDescription },
          },
          required: ["request"],
          additionalProperties: false,
        },
      },
    ],
    tool_choice: "auto",
  };
}

function toMessageItem(role: SpokenTurn["role"] | "system", text: string): LiveSocketEvent {
  return {
    type: "conversation.item.create",
    item: {
      type: "message",
      role,
      content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
    },
  };
}

function parseRequest(json: string): string {
  try {
    const parsed = AskAgentSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data.request.trim() : "";
  } catch {
    return "";
  }
}

/** What is being spoken now. The model sends audio faster than it plays. */
class SpokenItem {
  private item: { id: string; startedAt: number; sentMs: number } | null = null;

  sent(id: string, bytes: number): void {
    if (this.item?.id !== id) this.item = { id, startedAt: Date.now(), sentMs: 0 };
    this.item.sentMs += bytes / BYTES_PER_MS;
  }

  /** The event that tells the model how much of its reply was heard, when it was cut short. */
  cut(): LiveSocketEvent | null {
    const item = this.item;
    this.item = null;
    if (!item) return null;
    const heardMs = Date.now() - item.startedAt;
    if (heardMs >= item.sentMs) return null;
    return {
      type: "conversation.item.truncate",
      item_id: item.id,
      content_index: 0,
      audio_end_ms: Math.floor(heardMs),
    };
  }
}

/** GPT Realtime over one WebSocket. Takes over when GPT Live is used up or cannot connect. */
export async function openGptRealtimeCall(options: OpenLiveCallOptions): Promise<LiveCall> {
  const { events, gateway, handOver = ASK_AGENT, logger, signal } = options;
  let socket: LiveSocket | null = null;
  let clock: MicrophoneClock | null = null;
  // A call that fails while it opens is reported by the opening, not as a drop.
  let state: "opening" | "running" | "ended" = "opening";
  const send = (event: LiveSocketEvent) => socket?.send(event);
  const prompter = new ReplyPrompter(() => send({ type: "response.create" }));
  const spoken = new SpokenItem();
  let resolveStarted!: () => void;
  let rejectStarted!: (error: Error) => void;
  const started = new Promise<void>((resolve, reject) => {
    resolveStarted = resolve;
    rejectStarted = reject;
  });
  // A failure while the socket is still opening is reported by the opening itself.
  started.catch(() => undefined);

  function end(): void {
    state = "ended";
    prompter.stop();
    clock?.stop();
    socket?.close();
  }

  function dropped(reason: string): void {
    if (state === "ended") return;
    const wasRunning = state === "running";
    end();
    rejectStarted(new Error(`GPT Realtime did not start: ${reason}`));
    if (wasRunning) events.dropped(reason);
  }

  function onToolCall(event: LiveSocketEvent): void {
    const call = ToolCallEventSchema.safeParse(event);
    if (!call.success) return;
    const request = call.data.name === ASK_AGENT_TOOL ? parseRequest(call.data.arguments) : "";
    send({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: call.data.call_id,
        output: request ? handOver.accepted : "The request was empty.",
      },
    });
    if (request) events.handedOver({ id: call.data.call_id, text: request });
    else prompter.request();
  }

  function onError(event: LiveSocketEvent): void {
    const failure = ErrorEventSchema.safeParse(event);
    const { code, message } = failure.success ? failure.data.error : {};
    if (code === "conversation_already_has_active_response") return prompter.refused();
    logger.warn({ code, message }, "The live voice model reported an error");
    rejectStarted(new Error(message || "GPT Realtime refused the call"));
  }

  function onSaid(event: LiveSocketEvent, role: SpokenTurn["role"]): void {
    const said = TranscriptEventSchema.safeParse(event);
    const text = said.success ? said.data.transcript.trim() : "";
    if (text) events.said({ role, text });
  }

  function onEvent(event: LiveSocketEvent): void {
    switch (event.type) {
      case "session.updated":
        return resolveStarted();
      case "response.output_audio.delta": {
        const audio = AudioEventSchema.safeParse(event);
        if (!audio.success) return;
        const pcm = Buffer.from(audio.data.delta, "base64");
        spoken.sent(audio.data.item_id, pcm.length);
        return events.audio(pcm);
      }
      case "input_audio_buffer.speech_started": {
        const cut = spoken.cut();
        if (cut) send(cut);
        prompter.userSpoke();
        return events.userSpeaking(true);
      }
      case "input_audio_buffer.speech_stopped":
        prompter.userFinished();
        return events.userSpeaking(false);
      case "response.created":
        return prompter.replyStarted();
      case "response.done":
        return prompter.replyFinished();
      case "conversation.item.input_audio_transcription.completed":
        return onSaid(event, "user");
      case "response.output_audio_transcript.done":
        return onSaid(event, "assistant");
      case "response.function_call_arguments.done":
        return onToolCall(event);
      case "error":
        return onError(event);
    }
  }

  const timeout = setTimeout(
    () => rejectStarted(new Error("GPT Realtime did not start in time")),
    START_TIMEOUT_MS,
  );
  const abort = () => rejectStarted(new Error("The voice call was cancelled"));
  signal.addEventListener("abort", abort, { once: true });
  try {
    socket = await openLiveSocket({
      url: toSocketUrl(gateway.baseUrl, `/v1/realtime?model=${GPT_REALTIME_MODEL}`),
      apiKey: gateway.apiKey,
      signal,
      onEvent,
      onDropped: dropped,
    });
    send({ type: "session.update", session: toSession(options.instructions, handOver) });
    await started;
    state = "running";
  } catch (error) {
    end();
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
  for (const turn of options.history) send(toMessageItem(turn.role, turn.text));

  let frames: Buffer[] = [];
  clock = new MicrophoneClock((frame) => {
    frames.push(frame);
    if (frames.length < FRAMES_PER_APPEND) return;
    send({ type: "input_audio_buffer.append", audio: Buffer.concat(frames).toString("base64") });
    frames = [];
  });
  const microphone = clock;
  return {
    model: GPT_REALTIME_MODEL,
    hear: (pcm) => microphone.feed(pcm),
    // This model takes audio faster than it was spoken, so it catches up at once.
    replay: (pcm) => send({ type: "input_audio_buffer.append", audio: pcm.toString("base64") }),
    isBehind: () => false,
    say(text) {
      send(toMessageItem("system", text));
      prompter.request();
    },
    note: (text) => send(toMessageItem("system", text)),
    close: async () => end(),
  };
}
