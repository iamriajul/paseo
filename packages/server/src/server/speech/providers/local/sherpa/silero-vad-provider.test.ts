import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../../../test-utils/temp-dir.js";
import { ensureSileroVadModel } from "./silero-vad-provider.js";
import { resolveBundledSileroVadModelPath } from "./silero-vad-session.js";

test("sessions that start together never see a half-copied model", async () => {
  const modelsDir = await createTempDir("paseo-silero-");
  try {
    const { size } = await stat(resolveBundledSileroVadModelPath());
    // A second copy would have to replace a model in use, which Windows refuses.
    let copies = 0;
    const logger = pino({ level: "info" }, { write: () => void (copies += 1) });
    const sizes = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        for (let turn = 0; turn < i; turn += 1) await stat(modelsDir);
        return (await stat(await ensureSileroVadModel(modelsDir, logger))).size;
      }),
    );
    expect(copies).toBe(1);
    expect(new Set(sizes)).toEqual(new Set([size]));
    expect(await readdir(path.join(modelsDir, "silero-vad"))).toEqual(["silero_vad.onnx"]);
  } finally {
    await removeTempDir(modelsDir);
  }
});
