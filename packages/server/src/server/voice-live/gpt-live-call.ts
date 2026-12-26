import { z } from "zod";
import { createAudioPeer, type AudioPeer } from "./audio-peer.js";
import {
  LiveVoiceLimitError,
  type LiveCall,
  type LiveCallEvents,
  type OpenLiveCallOptions,
  type SpokenTurn,
} from "./live-call.js";
import {
  openLiveSocket,
  toSocketUrl,
  type LiveSocket,
  type LiveSocketEvent,
} from "./live-socket.js";

const CREATE_TIMEOUT_MS = 20_000;
// CLIProxyAPI moves to the next ChatGPT sign-in on each try, so one used-up plan is not the end.
const CREATE_ATTEMPTS = 3;
const MAX_APPEND_BYTES = 500;
// How long to wait for the model to say what the call used before hanging up.
const CLOSE_TIMEOUT_MS = 1000;

const LimitResponseSchema = z.object({
  error: z.object({
    type: z.literal("usage_limit_reached"),
    resets_at: z.number().optional(),
    resets_in_seconds: z.number().optional(),
  }),
  voice_limit_message: z.object({ description: z.string().optional() }).optional(),
});
const ErrorResponseSchema = z.object({ error: z.object({ message: z.string().min(1) }) });
const AnswerSchema = z.object({ sdp: z.string().min(1) });

const TurnEventSchema = z.object({
  turn_id: z.string().optional(),
  turn: z
    .object({
      id: z.string().optional(),
      role: z.string().optional(),
      transcript: z.string().nullish(),
    })
    .optional(),
});
const TranscriptEventSchema = z.object({
  turn_id: z.string().optional(),
  delta: z.string().optional(),
  item: z.object({ text: z.string().nullish() }).optional(),
});
const AudioEventSchema = z.object({ delta: z.string().min(1) });
const DelegationEventSchema = z.object({
  item: z.object({
    id: z.string().min(1),
    content: z.array(z.object({ type: z.string(), text: z.string().nullish() })).nullish(),
  }),
});
const ClosedEventSchema = z.object({
  usage: z.object({ audio_duration_ms: z.number().nullish() }).passthrough(),
});
const ErrorEventSchema = z.object({
  error: z.object({ code: z.string().nullish(), message: z.string().nullish() }),
});

interface CreatedCall {
  id: string;
  answer: string;
}

function parseAnswer(body: string): string | null {
  if (body.trimStart().startsWith("v=")) return body;
  try {
    const parsed = AnswerSchema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data.sdp : null;
  } catch {
    return null;
  }
}

function toCreateError(status: number, body: string): Error {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    payload = null;
  }
  const limit = LimitResponseSchema.safeParse(payload);
  if (limit.success) {
    const { resets_at: at, resets_in_seconds: seconds } = limit.data.error;
    let resetsAt: Date | null = null;
    if (at) resetsAt = new Date(at * 1000);
    else if (seconds) resetsAt = new Date(Date.now() + seconds * 1000);
    return new LiveVoiceLimitError(
      limit.data.voice_limit_message?.description || "ChatGPT live voice is used up for now",
      resetsAt,
    );
  }
  const failure = ErrorResponseSchema.safeParse(payload);
  const reason = failure.success ? `: ${failure.data.error.message}` : "";
  return new Error(`CLIProxyAPI returned ${status} for the voice call${reason}`);
}

function toSession(instructions: string, history: SpokenTurn[]) {
  const message = (role: string, type: string, text: string) => ({
    type: "message",
    role,
    content: [{ type, text }],
  });
  // ChatGPT replaces `instructions` with its own persona, and keeps a developer message. It ends a
  // call whose session names a voice, a language or tools.
  return {
    instructions,
    delegation: { type: "client" },
    initial_items: [
      message("developer", "input_text", instructions),
      ...history.map(({ role, text }) =>
        message(role, role === "user" ? "input_text" : "output_text", text),
      ),
    ],
  };
}

async function createCallOnce(options: OpenLiveCallOptions, offer: string): Promise<CreatedCall> {
  const form = new FormData();
  form.set("sdp", new Blob([offer], { type: "application/sdp" }));
  form.set(
    "session",
    new Blob([JSON.stringify(toSession(options.instructions, options.history))], {
      type: "application/json",
    }),
  );
  // Put together first: `fetch` streams a form in the background, and if that stream closes early it
  // fails with a rejection nobody can catch.
  const encoded = new Response(form);
  const contentType = encoded.headers.get("Content-Type") ?? "multipart/form-data";
  const requestBody = await encoded.arrayBuffer();
  const response = await fetch(`${options.gateway.baseUrl}/v1/live`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.gateway.apiKey}`,
      "OpenAI-Alpha": "quicksilver=v2",
      "Content-Type": contentType,
    },
    body: requestBody,
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(CREATE_TIMEOUT_MS)]),
  });
  const body = await response.text();
  if (!response.ok) throw toCreateError(response.status, body);
  const id = response.headers.get("location")?.split(/[?#]/)[0].split("/").findLast(Boolean);
  const answer = parseAnswer(body);
  if (!id || !answer) throw new Error("CLIProxyAPI answered the voice call without its details");
  return { id, answer };
}

async function createCall(options: OpenLiveCallOptions, offer: string): Promise<CreatedCall> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await createCallOnce(options, offer);
    } catch (error) {
      if (!(error instanceof LiveVoiceLimitError) || attempt === CREATE_ATTEMPTS) throw error;
    }
  }
}

/** Cuts text into pieces of at most `limit` UTF-8 bytes, never inside a character. */
export function splitByBytes(text: string, limit: number): string[] {
  const parts: string[] = [];
  let part = "";
  let size = 0;
  for (const character of text) {
    const bytes = Buffer.byteLength(character);
    if (part && size + bytes > limit) {
      parts.push(part);
      part = "";
      size = 0;
    }
    part += character;
    size += bytes;
  }
  if (part) parts.push(part);
  return parts;
}

class TurnReader {
  private readonly words = new Map<string, string>();
  private userTurn: string | null = null;
  private readonly finished = new Set<string>();

  constructor(private readonly events: LiveCallEvents) {}

  started(event: LiveSocketEvent): void {
    const { id, role } = this.identify(event);
    if (role === "user") this.userSpoke(id);
  }

  heard(event: LiveSocketEvent, role: SpokenTurn["role"]): void {
    const parsed = TranscriptEventSchema.safeParse(event);
    if (!parsed.success) return;
    const id = parsed.data.turn_id ?? role;
    // Words can arrive after their turn closed; the closed turn already carried its text.
    if (this.finished.has(id)) return;
    this.words.set(
      id,
      (this.words.get(id) ?? "") + (parsed.data.delta ?? parsed.data.item?.text ?? ""),
    );
    if (role === "user") this.userSpoke(id);
  }

  done(event: LiveSocketEvent): void {
    const { id, role, transcript } = this.identify(event);
    if (role !== "user" && role !== "assistant") return;
    const text = (transcript || this.words.get(id) || this.words.get(role) || "").trim();
    this.words.delete(id);
    this.words.delete(role);
    if (id !== role) this.finished.add(id);
    if (role === "user") {
      this.userTurn = null;
      this.events.userSpeaking(false);
    }
    if (text) this.events.said({ role, text });
  }

  /** What the user has said in the turn that is still open. */
  openUserWords(): string {
    return this.userTurn ? (this.words.get(this.userTurn) ?? "").trim() : "";
  }

  private userSpoke(id: string): void {
    this.userTurn ??= id;
    this.events.userSpeaking(true);
  }

  private identify(event: LiveSocketEvent) {
    const parsed = TurnEventSchema.safeParse(event);
    const turn = parsed.success ? parsed.data.turn : undefined;
    const role = turn?.role;
    const id = turn?.id ?? (parsed.success ? parsed.data.turn_id : undefined) ?? role ?? "";
    return { id, role, transcript: turn?.transcript };
  }
}

/**
 * GPT Live on a ChatGPT sign-in: a WebRTC call for the microphone, a socket for the rest. ChatGPT
 * chooses the model version. It accepts any name, so naming one would prove nothing.
 */
export async function openGptLiveCall(options: OpenLiveCallOptions): Promise<LiveCall> {
  const { events, gateway, logger, signal } = options;
  let socket: LiveSocket | null = null;
  // A call that fails while it opens is reported by the opening, not as a drop.
  let state: "opening" | "running" | "closing" | "ended" = "opening";
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const send = (event: LiveSocketEvent) => socket?.send(event);
  const turns = new TurnReader(events);
  let peer: AudioPeer | null = null;

  async function end(): Promise<void> {
    state = "ended";
    socket?.close();
    await peer?.close();
  }

  function dropped(reason: string): void {
    if (state === "ended") return;
    if (state === "closing") return resolveClosed();
    const wasRunning = state === "running";
    void end().catch((error: unknown) =>
      logger.warn({ err: error }, "Closing a dropped voice call failed"),
    );
    if (wasRunning) events.dropped(reason);
  }

  function isEnded(): boolean {
    return state === "ended";
  }

  function logUsage(event: LiveSocketEvent): void {
    const parsed = ClosedEventSchema.safeParse(event);
    const usage = parsed.success ? parsed.data.usage : undefined;
    logger.info({ audioDurationMs: usage?.audio_duration_ms, usage }, "Live voice call usage");
  }

  function onEvent(event: LiveSocketEvent): void {
    if (event.type === "session.closed") {
      logUsage(event);
      return dropped("the model ended the call");
    }
    if (state === "closing") return;
    switch (event.type) {
      case "session.output_audio.delta": {
        const audio = AudioEventSchema.safeParse(event);
        if (audio.success) events.audio(Buffer.from(audio.data.delta, "base64"));
        return;
      }
      case "turn.created":
        return turns.started(event);
      case "input_transcript.added":
        return turns.heard(event, "user");
      case "output_transcript.added":
        return turns.heard(event, "assistant");
      case "turn.done":
        return turns.done(event);
      case "delegation.created": {
        const delegation = DelegationEventSchema.safeParse(event);
        if (!delegation.success) return;
        const { id, content } = delegation.data.item;
        const text = (content ?? [])
          .filter((part) => part.type === "input_text")
          .map((part) => part.text ?? "")
          .join("")
          .trim();
        return events.handedOver({ id, text: text || turns.openUserWords() });
      }
      case "error": {
        const failure = ErrorEventSchema.safeParse(event);
        const code = failure.success ? failure.data.error.code : undefined;
        logger.warn(
          { code, message: failure.success ? failure.data.error.message : undefined },
          "The live voice model reported an error",
        );
      }
    }
  }

  function append(channel: "speakable" | "commentary", text: string, requestId?: string): void {
    for (const part of splitByBytes(text, MAX_APPEND_BYTES)) {
      send({
        ...(requestId
          ? { type: "delegation.context.append", delegation_item_id: requestId }
          : { type: "session.context.append" }),
        channel,
        content: [{ type: "input_text", text: part }],
      });
    }
  }

  try {
    peer = await createAudioPeer();
    const call = await createCall(options, peer.offer);
    peer.onDropped(dropped);
    // Together these take as long as the slower one, which the user waits for.
    const connecting = peer.connect(call.answer);
    const opening = openLiveSocket({
      url: toSocketUrl(gateway.baseUrl, `/v1/live/${encodeURIComponent(call.id)}`),
      apiKey: gateway.apiKey,
      signal,
      onEvent,
      onDropped: dropped,
    });
    const results = await Promise.allSettled([connecting, opening]);
    if (results[1].status === "fulfilled") socket = results[1].value;
    for (const result of results) if (result.status === "rejected") throw result.reason;
    signal.throwIfAborted();
    if (isEnded()) throw new Error("The voice call ended while it was opening");
    state = "running";
  } catch (error) {
    await end();
    throw error;
  }

  const microphone = peer;
  return {
    model: "gpt-live",
    hear: (pcm) => microphone.hear(pcm),
    replay: (pcm) => microphone.replay(pcm),
    isBehind: () => microphone.isBehind(),
    // The model picks its own moment to speak. It refuses `response.create` on such a call.
    say: (text, requestId) => append("speakable", text, requestId),
    note: (text) => append("commentary", text),
    async close() {
      if (state !== "running") return;
      state = "closing";
      send({ type: "session.close" });
      const timeout = setTimeout(resolveClosed, CLOSE_TIMEOUT_MS);
      await closed;
      clearTimeout(timeout);
      await end();
    },
  };
}
