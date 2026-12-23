import { afterEach, expect, it, vi } from "vitest";
import { createAudioEngine } from "./audio-engine.web";

const RATE = 24000;
const CHUNK_SECONDS = 0.1;
const chunk = () => new Uint8Array(RATE * CHUNK_SECONDS * 2).fill(1);

afterEach(() => {
  vi.restoreAllMocks();
});

it("starts each chunk of a stream exactly where the one before it ends", async () => {
  const start = vi.spyOn(AudioBufferSourceNode.prototype, "start");
  const stop = vi.spyOn(AudioBufferSourceNode.prototype, "stop");
  // The test page has no user gesture, so the context may stay suspended. Its clock still schedules.
  vi.spyOn(AudioContext.prototype, "resume").mockResolvedValue(undefined);
  const engine = createAudioEngine({ onCaptureData: () => {}, onVolumeLevel: () => {} });
  await engine.initialize();
  try {
    const stream = engine.openPcmStream(RATE);
    stream.write(chunk());
    stream.write(chunk());
    stream.write(chunk());
    const [first, second, third] = start.mock.calls.map(([when]) => when ?? 0);
    expect(second - first).toBeCloseTo(CHUNK_SECONDS, 6);
    expect(third - second).toBeCloseTo(CHUNK_SECONDS, 6);

    stream.stop();
    expect(stop).toHaveBeenCalledTimes(3);
  } finally {
    await engine.destroy();
  }
});
