/** Softer than any speech into a phone, louder than the noise a phone leaves on the line. */
const MIN_SPEECH_LEVEL = 300;
const SPEECH_OVER_NOISE = 3;
const START_NOISE_LEVEL = 50;
/** Doubles in about seven seconds, so a steady noise stops counting as speech. */
const NOISE_RISE_PER_MS = 1.0001;

/**
 * Hears whether the user makes a sound. The live models' own turn events cannot be relied on for
 * that: GPT Live sometimes never reports the end of a turn.
 */
export class CallerEar {
  private noiseLevel = START_NOISE_LEVEL;

  constructor(private readonly sampleRate: number) {}

  isSpeech(pcm: Buffer): boolean {
    const samples = Math.floor(pcm.length / 2);
    if (samples === 0) return false;
    let energy = 0;
    for (let i = 0; i < samples; i += 1) energy += pcm.readInt16LE(i * 2) ** 2;
    const level = Math.sqrt(energy / samples);
    const ms = (samples / this.sampleRate) * 1000;
    const risen = Math.max(1, this.noiseLevel) * NOISE_RISE_PER_MS ** ms;
    this.noiseLevel = Math.min(level, risen);
    return level > Math.max(MIN_SPEECH_LEVEL, this.noiseLevel * SPEECH_OVER_NOISE);
  }
}
