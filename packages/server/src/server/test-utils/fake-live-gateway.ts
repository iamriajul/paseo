import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import OpusScript from "opusscript";
import * as werift from "werift";
import { WebSocketServer, type WebSocket } from "ws";

export type GatewayEvent = { type: string } & Record<string, unknown>;
type LiveAnswer = "answer" | "used-up" | "cooling-down" | "broken";

export function tone(ms: number, rate: number): Buffer {
  const pcm = Buffer.alloc(((rate * ms) / 1000) * 2);
  for (let i = 0; i < pcm.length / 2; i += 1) {
    pcm.writeInt16LE(Math.round(9000 * Math.sin((i * 2 * Math.PI * 440) / rate)), i * 2);
  }
  return pcm;
}

export function peak(pcm: Buffer): number {
  let highest = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2)
    highest = Math.max(highest, Math.abs(pcm.readInt16LE(i)));
  return highest;
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Speaks the Gateway's side of both live models: WebRTC and its side channel, and the Realtime socket. */
export class FakeLiveGateway {
  liveAnswers: LiveAnswer[] = [];
  realtime: boolean | "cooling-down" = true;
  readonly liveSessions: Array<Record<string, unknown>> = [];
  readonly received: GatewayEvent[] = [];
  readonly authorizations = new Set<string | undefined>();
  /** When `/v1/quota` says the only account is back. Without it that route does not exist. */
  cooldownUntil: string | null = null;
  /** Answers the judge from the transcript it is shown. Without it the Gateway has no text model. */
  judge: ((transcript: string) => Record<string, unknown>) | null = null;
  heardPeak = 0;
  channel: WebSocket | null = null;
  channelPath = "";
  private closing = false;
  private readonly peers: werift.RTCPeerConnection[] = [];
  private readonly http: Server;
  private readonly sockets = new WebSocketServer({ noServer: true });

  constructor() {
    this.http = createServer((request, response) => {
      this.authorizations.add(request.headers.authorization);
      // A daemon that uses this as its Gateway also asks for models.
      if (this.cooldownUntil && request.url?.startsWith("/v1/quota?")) {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify([this.coolingAccount(this.cooldownUntil)]));
      } else if (this.judge && request.url === "/v1/models") {
        response.end(JSON.stringify({ data: [{ id: "claude-haiku-5-5" }] }));
      } else if (this.judge && request.url === "/v1/chat/completions") {
        void this.answerJudge(request, response, this.judge);
      } else if (request.url === "/v1/live") void this.answerCall(request, response);
      else response.writeHead(404).end();
    });
    this.http.on("upgrade", (request, socket, head) => {
      this.authorizations.add(request.headers.authorization);
      const isRealtime = request.url?.startsWith("/v1/realtime") ?? false;
      if (isRealtime && this.realtime === "cooling-down") {
        socket.end(
          "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 1800\r\nContent-Length: 0\r\n\r\n",
        );
        return;
      }
      if (isRealtime && !this.realtime) {
        socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
        return;
      }
      this.sockets.handleUpgrade(request, socket, head, (channel) => {
        this.channel = channel;
        this.channelPath = request.url ?? "";
        channel.on("message", (data) => {
          const event = JSON.parse(data.toString()) as GatewayEvent;
          this.received.push(event);
          if (event.type === "session.update") this.send({ type: "session.updated" });
          if (event.type === "session.close") {
            this.send({ type: "session.closed", usage: { audio_duration_ms: 4000 } });
          }
        });
      });
    });
  }

  async listen(): Promise<string> {
    await new Promise<void>((resolve) => this.http.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
  }

  send(event: GatewayEvent): void {
    this.channel?.send(JSON.stringify(event));
  }

  ofType(type: string): GatewayEvent[] {
    return this.received.filter((event) => event.type === type);
  }

  async close(): Promise<void> {
    this.closing = true;
    this.channel?.terminate();
    await Promise.all(this.peers.map((peer) => peer.close()));
    this.http.closeAllConnections();
    await new Promise((resolve) => this.http.close(resolve));
  }

  private async answerJudge(
    request: IncomingMessage,
    response: ServerResponse,
    judge: NonNullable<FakeLiveGateway["judge"]>,
  ): Promise<void> {
    const body = JSON.parse((await readBody(request)).toString()) as {
      messages: { content: string }[];
    };
    const prompt = body.messages.at(-1)?.content ?? "";
    const transcript = prompt.slice(prompt.indexOf("The transcript:\n") + 16);
    const content = JSON.stringify(judge(transcript));
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ choices: [{ message: { content } }] }));
  }

  private coolingAccount(until: string) {
    return {
      provider: "codex",
      type: "oauth",
      in_cooldown: true,
      cooldown_until: until,
      windows: [],
    };
  }

  private async answerCall(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const { status, body } = await this.createCall(request);
      response.writeHead(status, { Location: `/v1/live/rtc_${this.liveSessions.length}` });
      response.end(body);
    } catch (error) {
      // A test may end while a call is being opened, which closes the peer under it.
      if (!this.closing) throw error;
      response.destroy();
    }
  }

  private async createCall(request: IncomingMessage): Promise<{ status: number; body: string }> {
    const form = await new Response(new Uint8Array(await readBody(request)), {
      headers: { "Content-Type": request.headers["content-type"] ?? "" },
    }).formData();
    const read = async (name: string) => await (form.get(name) as File).text();
    this.liveSessions.push(JSON.parse(await read("session")) as Record<string, unknown>);
    const answer = this.liveAnswers.shift() ?? "answer";
    if (answer === "broken") return { status: 500, body: '{"error":{"message":"no relay"}}' };
    if (answer === "cooling-down") return { status: 429, body: "" };
    if (answer === "used-up") {
      return {
        status: 429,
        body: JSON.stringify({
          error: { type: "usage_limit_reached", resets_in_seconds: 3600 },
          voice_limit_message: { description: "Voice is back at 5 PM." },
        }),
      };
    }
    const peer = new werift.RTCPeerConnection({
      iceServers: [],
      iceUseDefaultStunServer: false,
      codecs: {
        audio: [
          new werift.RTCRtpCodecParameters({
            mimeType: "audio/opus",
            clockRate: 48000,
            channels: 2,
          }),
        ],
      },
    });
    this.peers.push(peer);
    const decoder = new OpusScript(24000, 1);
    peer.onTrack.subscribe((track) =>
      track.onReceiveRtp.subscribe((packet) => {
        this.heardPeak = Math.max(this.heardPeak, peak(decoder.decode(packet.payload)));
      }),
    );
    await peer.setRemoteDescription({ type: "offer", sdp: await read("sdp") });
    await peer.setLocalDescription(await peer.createAnswer());
    return { status: 200, body: peer.localDescription!.sdp };
  }
}
