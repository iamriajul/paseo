import type { ClientRequest, IncomingMessage } from "node:http";
import { WebSocket, type RawData } from "ws";
import { toVoiceLimitError } from "./voice-limit.js";

const OPEN_TIMEOUT_MS = 15_000;
const MAX_REFUSAL_BYTES = 64 * 1024;

export type LiveSocketEvent = { type: string } & Record<string, unknown>;

interface OpenLiveSocketOptions {
  url: string;
  apiKey: string;
  signal: AbortSignal;
  onEvent(event: LiveSocketEvent): void;
  onDropped(reason: string): void;
}

/** A JSON event channel to the Gateway. */
export interface LiveSocket {
  send(event: LiveSocketEvent): void;
  close(): void;
}

function parseEvent(data: RawData): LiveSocketEvent | null {
  try {
    const event: unknown = JSON.parse(data.toString());
    if (typeof event !== "object" || event === null || !("type" in event)) return null;
    return typeof event.type === "string" ? { ...event, type: event.type } : null;
  } catch {
    return null;
  }
}

/** What a server said instead of opening the socket. Never rejects: a cut-off text is enough. */
async function readRefusal(request: ClientRequest, response: IncomingMessage): Promise<string> {
  const timeout = setTimeout(() => response.destroy(), OPEN_TIMEOUT_MS);
  let body = "";
  try {
    for await (const chunk of response) {
      body += String(chunk);
      if (body.length > MAX_REFUSAL_BYTES) break;
    }
  } catch {
    // The status alone says enough.
  }
  clearTimeout(timeout);
  request.destroy();
  return body;
}

export function openLiveSocket(options: OpenLiveSocketOptions): Promise<LiveSocket> {
  const { signal } = options;
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const socket = new WebSocket(options.url, {
      headers: { Authorization: `Bearer ${options.apiKey}`, "OpenAI-Alpha": "quicksilver=v2" },
      handshakeTimeout: OPEN_TIMEOUT_MS,
    });
    let state: "opening" | "open" | "closed" = "opening";

    function end(reason: string, refusal?: Error): void {
      const previous = state;
      state = "closed";
      signal.removeEventListener("abort", abort);
      if (previous === "opening") {
        reject(refusal ?? new Error(`Could not open the voice channel: ${reason}`));
      } else if (previous === "open") options.onDropped(reason);
    }
    function abort(): void {
      end("cancelled");
      socket.terminate();
    }
    signal.addEventListener("abort", abort, { once: true });

    socket.on("open", () => {
      state = "open";
      signal.removeEventListener("abort", abort);
      resolve({
        send(event) {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
        },
        close() {
          state = "closed";
          socket.close();
        },
      });
    });
    socket.on("message", (data) => {
      const event = state === "open" ? parseEvent(data) : null;
      if (event) options.onEvent(event);
    });
    socket.on("unexpected-response", (request, response) => {
      void readRefusal(request, response).then((body) => {
        const status = response.statusCode;
        const retryAfter = response.headers["retry-after"];
        const limit = toVoiceLimitError({ status, body, retryAfter });
        return end(`CLIProxyAPI returned ${status}`, limit ?? undefined);
      });
    });
    socket.on("error", (error) => end(error.message));
    socket.on("close", (code, reason) => {
      const text = reason.toString();
      end(`closed with code ${code}${text ? `: ${text}` : ""}`);
    });
  });
}

export function toSocketUrl(gatewayBaseUrl: string, path: string): string {
  return `${gatewayBaseUrl.replace(/^http/i, "ws")}${path}`;
}
