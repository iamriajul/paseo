import { expect, test } from "vitest";
import { tone } from "../test-utils/fake-live-gateway.js";
import { CallerEar } from "./caller-ear.js";

const RATE = 16_000;

function noise(ms: number, peak: number): Buffer {
  const pcm = Buffer.alloc((RATE * ms * 2) / 1000);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(i % 4 === 0 ? peak : -peak, i);
  return pcm;
}

test("hears speech, and not the faint noise of a quiet line", () => {
  const ear = new CallerEar(RATE);
  expect(ear.isSpeech(noise(20, 40))).toBe(false);
  expect(ear.isSpeech(tone(20, RATE))).toBe(true);
  expect(ear.isSpeech(noise(20, 40))).toBe(false);
  expect(ear.isSpeech(Buffer.alloc(0))).toBe(false);
});

test("gets used to a noisy room, and still hears speech over it", () => {
  const ear = new CallerEar(RATE);
  const minute = 3000;
  for (let i = 0; i < minute; i += 1) ear.isSpeech(noise(20, 900));
  expect(ear.isSpeech(noise(20, 900))).toBe(false);
  expect(ear.isSpeech(tone(20, RATE))).toBe(true);
});
