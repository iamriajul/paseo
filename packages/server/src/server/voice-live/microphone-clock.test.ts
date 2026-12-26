import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MICROPHONE_FRAME_BYTES, MicrophoneClock } from "./microphone-clock.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function frames(count: number, first = 1): Buffer {
  return Buffer.concat(
    Array.from({ length: count }, (_, i) => Buffer.alloc(MICROPHONE_FRAME_BYTES, first + i)),
  );
}

test("live audio that piles up is cut to the latest 300 ms", () => {
  const sent: number[] = [];
  const clock = new MicrophoneClock((frame) => sent.push(frame[0]));
  clock.feed(frames(50));
  vi.advanceTimersByTime(20 * 50);
  clock.stop();
  expect(sent.slice(0, 15)).toEqual(Array.from({ length: 15 }, (_, i) => i + 36));
});

test("replayed speech plays in full at its own pace, then silence follows", () => {
  const sent: number[] = [];
  const clock = new MicrophoneClock((frame) => sent.push(frame[0]));
  clock.replay(frames(60));
  clock.replay(frames(40, 61));
  vi.advanceTimersByTime(20 * 50);
  expect(sent).toHaveLength(50);
  expect(clock.isBehind()).toBe(true);
  vi.advanceTimersByTime(20 * 52);
  clock.stop();
  expect(sent).toEqual([...Array.from({ length: 100 }, (_, i) => i + 1), 0, 0]);
  expect(clock.isBehind()).toBe(false);
});
