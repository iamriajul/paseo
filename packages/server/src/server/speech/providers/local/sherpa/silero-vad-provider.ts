import { randomUUID } from "node:crypto";
import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

import type { Logger } from "pino";

import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../../../turn-detection-provider.js";
import {
  resolveBundledSileroVadModelPath,
  SherpaSileroVadSession,
  type SherpaSileroVadSessionConfig,
} from "./silero-vad-session.js";

const SILERO_VAD_DIR = "silero-vad";
const SILERO_VAD_FILE = "silero_vad.onnx";

/** Sessions of one process share a copy that is under way. */
const pendingProvisions = new Map<string, Promise<void>>();

async function isModelInPlace(modelPath: string): Promise<boolean> {
  try {
    const s = await stat(modelPath);
    return s.isFile() && s.size > 0;
  } catch {
    return false;
  }
}

async function provideModel(destPath: string, logger: Logger): Promise<void> {
  if (await isModelInPlace(destPath)) return;
  await mkdir(path.dirname(destPath), { recursive: true });
  // Renamed into place: a session that starts meanwhile would load a half-written model, and that
  // aborts the whole speech worker.
  const partialPath = `${destPath}.${randomUUID()}.tmp`;
  try {
    await copyFile(resolveBundledSileroVadModelPath(), partialPath);
    await rename(partialPath, destPath);
  } catch (error) {
    await rm(partialPath, { force: true });
    // Another process was first. Windows refuses to replace a model that is already in use.
    if (await isModelInPlace(destPath)) return;
    throw error;
  }
  logger.info({ destPath }, "Copied Silero VAD model to models directory");
}

/**
 * Ensure the Silero VAD ONNX model exists in modelsDir where native code can
 * read it. The bundled asset lives inside Electron's app.asar which native C++
 * cannot open, so we copy it out on first run using Node.js fs (asar-aware).
 */
export async function ensureSileroVadModel(modelsDir: string, logger: Logger): Promise<string> {
  const destPath = path.join(modelsDir, SILERO_VAD_DIR, SILERO_VAD_FILE);
  let provision = pendingProvisions.get(destPath);
  if (!provision) {
    provision = provideModel(destPath, logger).finally(() => pendingProvisions.delete(destPath));
    pendingProvisions.set(destPath, provision);
  }
  await provision;
  return destPath;
}

export class SherpaSileroTurnDetectionProvider implements TurnDetectionProvider {
  public readonly id = "local" as const;

  private readonly config: SherpaSileroVadSessionConfig;
  private readonly logger: Logger;

  constructor(config: SherpaSileroVadSessionConfig, logger: Logger) {
    this.config = config;
    this.logger = logger.child({
      module: "speech",
      provider: "local",
      component: "silero-vad",
    });
  }

  createSession(params: { logger: Logger; confirmMs?: number }): TurnDetectionSession {
    this.logger.debug(
      { sampleRate: this.config.sampleRate, modelPath: this.config.modelPath },
      "Creating Silero VAD turn-detection session",
    );
    return new SherpaSileroVadSession({
      logger: params.logger.child({
        provider: "local",
        component: "silero-vad-session",
      }),
      config: { ...this.config, confirmMs: params.confirmMs ?? this.config.confirmMs },
    });
  }
}
