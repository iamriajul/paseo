import { LIVE_SAMPLE_RATE } from "./live-call.js";
import { MicrophoneClock } from "./microphone-clock.js";

// RTP timestamps for Opus always count at 48 kHz.
const OPUS_CLOCK_RATE = 48_000;
const FRAME_SAMPLES = LIVE_SAMPLE_RATE / 50;
const CONNECT_TIMEOUT_MS = 15_000;

/** The daemon's end of a WebRTC call that carries the user's microphone to the model. */
export interface AudioPeer {
  readonly offer: string;
  connect(answer: string): Promise<void>;
  hear(pcm: Buffer): void;
  replay(pcm: Buffer): void;
  isBehind(): boolean;
  onDropped(listener: (reason: string) => void): void;
  close(): Promise<void>;
}

export async function createAudioPeer(): Promise<AudioPeer> {
  // Loaded per call: most daemons never open one.
  const [werift, { default: OpusScript }] = await Promise.all([
    import("werift"),
    import("opusscript"),
  ]);
  const connection = new werift.RTCPeerConnection({
    // The far end is reached at a public or routed address and learns ours from the first packet,
    // so no third-party STUN server is asked.
    iceServers: [],
    iceUseDefaultStunServer: false,
    codecs: {
      audio: [
        new werift.RTCRtpCodecParameters({
          mimeType: "audio/opus",
          clockRate: OPUS_CLOCK_RATE,
          channels: 2,
          payloadType: 111,
          parameters: "minptime=10;useinbandfec=1",
        }),
      ],
      video: [],
    },
  });
  const encoder = new OpusScript(LIVE_SAMPLE_RATE, 1, OpusScript.Application.VOIP);
  const microphone = new werift.MediaStreamTrack({ kind: "audio" });
  connection.addTransceiver(microphone, { direction: "sendrecv" });

  let clock: MicrophoneClock | null = null;
  let sequenceNumber = 0;
  let timestamp = 0;
  let closed = false;

  function sendFrame(pcm: Buffer): void {
    const header = new werift.RtpHeader({
      sequenceNumber,
      timestamp,
      payloadType: 111,
      marker: sequenceNumber === 0,
    });
    microphone.writeRtp(new werift.RtpPacket(header, encoder.encode(pcm, FRAME_SAMPLES)));
    sequenceNumber = (sequenceNumber + 1) & 0xffff;
    timestamp = (timestamp + (FRAME_SAMPLES * OPUS_CLOCK_RATE) / LIVE_SAMPLE_RATE) >>> 0;
  }

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    clock?.stop();
    await connection.close();
    encoder.delete();
  }

  try {
    await connection.setLocalDescription(await connection.createOffer());
  } catch (error) {
    await close();
    throw error;
  }
  const offer = connection.localDescription?.sdp;
  if (!offer) {
    await close();
    throw new Error("Could not prepare the voice call");
  }

  return {
    offer,
    async connect(answer) {
      await connection.setRemoteDescription({ type: "answer", sdp: answer });
      if (connection.connectionState !== "connected") {
        await connection.connectionStateChange
          .watch((state) => state === "connected", CONNECT_TIMEOUT_MS)
          .catch((error: unknown) => {
            throw new Error("The voice call's audio did not connect", { cause: error });
          });
      }
      clock = new MicrophoneClock(sendFrame);
    },
    hear: (pcm) => clock?.feed(pcm),
    replay: (pcm) => clock?.replay(pcm),
    isBehind: () => clock?.isBehind() ?? false,
    onDropped(listener) {
      connection.connectionStateChange.subscribe((state) => {
        if (!closed && (state === "failed" || state === "closed")) listener(`audio ${state}`);
      });
    },
    close,
  };
}
