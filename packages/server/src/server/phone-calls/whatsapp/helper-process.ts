import { createInterface } from "node:readline";
import type pino from "pino";
import { z } from "zod";
import { spawnProcess } from "../../../utils/spawn.js";

const READY_TIMEOUT_MS = 15_000;
const EXIT_TIMEOUT_MS = 3000;
/** All the program learns about this computer. It gets none of Paseo's settings or keys. */
const PASSED_ENV = ["HOME", "PATH", "LANG", "TZ", "RUST_LOG"];

const HelperEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready"), protocol: z.number(), version: z.string() }),
  z.object({
    type: z.literal("link"),
    state: z.enum(["unlinked", "pairing", "connecting", "connected", "logged_out"]),
    qr: z.string().nullish(),
    code: z.string().nullish(),
    expiresAt: z.number().nullish(),
    account: z.string().nullish(),
  }),
  z.object({
    type: z.literal("call"),
    callId: z.string(),
    state: z.enum(["dialing", "ringing", "answered", "ended"]),
    reason: z
      .enum(["hangup_local", "hangup_remote", "declined", "busy", "no_answer", "failed"])
      .nullish(),
    detail: z.string().nullish(),
  }),
  z.object({ type: z.literal("audio"), callId: z.string(), pcm: z.string() }),
  z.object({
    type: z.literal("error"),
    code: z.string(),
    message: z.string(),
    callId: z.string().nullish(),
  }),
]);
export type HelperEvent = z.infer<typeof HelperEventSchema>;

export type HelperCommand =
  | { type: "pair"; method: "qr" }
  | { type: "pair"; method: "code"; phone: string }
  | { type: "cancel_pair" }
  | { type: "call"; callId: string; to: string; ringTimeoutMs: number }
  | { type: "audio"; callId: string; pcm: string }
  | { type: "clear_audio"; callId: string }
  | { type: "hangup"; callId: string; afterQueued: boolean }
  | { type: "unlink" }
  | { type: "shutdown" };

export interface HelperProcess {
  send(command: HelperCommand): void;
  /** Resolves once the program is gone. */
  stop(): Promise<void>;
}

interface StartHelperOptions {
  program: string;
  stateDirectory: string;
  allowedNumber: string | null;
  logger: pino.Logger;
  onEvent(event: HelperEvent): void;
  /** Called once, also after `stop`. */
  onExit(reason: string): void;
}

function parseEvent(line: string): HelperEvent | null {
  try {
    const parsed = HelperEventSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Runs the call program once and speaks its JSON-lines protocol. */
export function startHelper(options: StartHelperOptions): HelperProcess {
  const { logger } = options;
  const env = Object.fromEntries(PASSED_ENV.map((name) => [name, process.env[name]]));
  const child = spawnProcess(
    options.program,
    [
      "--state-dir",
      options.stateDirectory,
      ...(options.allowedNumber ? ["--allow", options.allowedNumber] : []),
    ],
    { cwd: options.stateDirectory, env, stdio: ["pipe", "pipe", "pipe"] },
  );
  let exited = false;
  let resolveExit!: () => void;
  const exit = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });
  const readyTimer = setTimeout(() => {
    logger.warn("The call program did not get ready in time");
    child.kill("SIGKILL");
  }, READY_TIMEOUT_MS);

  function onGone(reason: string): void {
    if (exited) return;
    exited = true;
    clearTimeout(readyTimer);
    resolveExit();
    options.onExit(reason);
  }

  child.once("error", (error) => onGone(`The call program could not start: ${error.message}`));
  child.once("exit", (code, signal) => onGone(`The call program stopped (${signal ?? code})`));
  // A write can race the exit, which `exit` reports.
  child.stdin?.on("error", () => undefined);
  if (child.stdout) {
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = parseEvent(line);
      if (!event) {
        // Not logged as it is: it may hold sound or a number.
        logger.warn({ length: line.length }, "The call program sent a line Paseo does not know");
        return;
      }
      if (event.type === "ready") clearTimeout(readyTimer);
      if (!exited) options.onEvent(event);
    });
  }
  if (child.stderr) {
    createInterface({ input: child.stderr }).on("line", (line) => logger.debug({ line }, "helper"));
  }

  return {
    send(command) {
      if (!exited && child.stdin?.writable) child.stdin.write(`${JSON.stringify(command)}\n`);
    },
    async stop() {
      if (exited) return;
      child.stdin?.end();
      const killTimer = setTimeout(() => child.kill("SIGKILL"), EXIT_TIMEOUT_MS);
      await exit;
      clearTimeout(killTimer);
    },
  };
}
