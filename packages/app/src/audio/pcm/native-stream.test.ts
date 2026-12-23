import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openNativePcmStream } from "./index";

const MS_100_AT_24K = new Uint8Array(4800).fill(1);

describe("native PCM stream", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function open() {
    const played: number[] = [];
    const output = {
      resumePlayback: vi.fn(),
      stopPlayback: vi.fn(),
      playPCMData: (pcm: Uint8Array) => {
        played.push(pcm.length);
      },
    };
    return { stream: openNativePcmStream(24000, output), played, output };
  }

  it("leads with silence once, then queues chunks back to back at the engine's rate", () => {
    const { stream, played } = open();
    stream.write(MS_100_AT_24K);
    vi.advanceTimersByTime(90);
    stream.write(MS_100_AT_24K);
    // 120 ms and twice 100 ms at 16 kHz.
    expect(played).toEqual([3840, 3200, 3200]);
  });

  it("leads again after running dry", () => {
    const { stream, played } = open();
    stream.write(MS_100_AT_24K);
    vi.advanceTimersByTime(500);
    stream.write(MS_100_AT_24K);
    expect(played).toEqual([3840, 3200, 3840, 3200]);
  });

  it("finishes when the queued audio has played", async () => {
    const { stream } = open();
    stream.write(MS_100_AT_24K);
    const finished = vi.fn();
    void stream.finish().then(finished);
    await vi.advanceTimersByTimeAsync(219);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(finished).toHaveBeenCalled();
  });
});
