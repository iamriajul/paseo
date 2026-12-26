import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { InsightsReply, InsightsResults, InsightsTask, InsightsWorkerData } from "./worker.js";

export type { InsightsTask } from "./worker.js";

const IDLE_TIMEOUT_MS = 120_000;
/** Long enough to read most chats whole, short enough that a huge one shows its recent part. */
const READ_BUDGET_MS = 1_200;

const source = import.meta.url.endsWith(".ts");
const workerUrl = new URL(source ? "./worker.ts" : "./worker.js", import.meta.url);
// Same development loader as the thumbnail renderer: packaged workers run plain JavaScript.
const workerEntrypoint = source
  ? `import(${JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve("tsx/esm/api")).href)}).then(({ register }) => { register(); return import(${JSON.stringify(workerUrl.href)}); });`
  : workerUrl;

interface Pending {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
}

/**
 * Sums up sessions on a worker thread. A long session's chat is over a hundred megabytes of
 * stored rows, which on the daemon's own thread would stall every agent stream for seconds. The
 * worker reads the daemon database through its own read-only connection and exits when idle.
 */
export class SessionInsightsReader {
  private worker: Worker | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private closed = false;

  constructor(private readonly options: { databaseFile: string; readBudgetMs?: number }) {}

  run<K extends InsightsTask["kind"]>(
    task: Extract<InsightsTask, { kind: K }>,
  ): Promise<InsightsResults[K]> {
    if (this.closed) return Promise.reject(new Error("Session insights are closed"));
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const worker = this.worker ?? this.start();
    const id = ++this.nextId;
    return new Promise<InsightsResults[K]>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, task }, []);
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const worker = this.worker;
    this.stop(new Error("Session insights are closed"));
    await worker?.terminate();
  }

  private start(): Worker {
    const worker = new Worker(workerEntrypoint, {
      eval: source,
      execArgv: [],
      workerData: {
        databaseFile: this.options.databaseFile,
        readBudgetMs: this.options.readBudgetMs ?? READ_BUDGET_MS,
      } satisfies InsightsWorkerData,
      // Node 22 prints an experimental warning when the worker loads node:sqlite; the daemon
      // already printed it once.
      stderr: true,
    });
    worker.stderr.resume();
    worker.unref();
    this.worker = worker;
    worker.on("message", (reply: InsightsReply) => this.settle(reply));
    worker.on("error", (error) => this.stopIfCurrent(worker, error));
    worker.on("exit", (code) =>
      this.stopIfCurrent(worker, new Error(`Session insights worker exited (code ${code})`)),
    );
    return worker;
  }

  private settle(reply: InsightsReply): void {
    const pending = this.pending.get(reply.id);
    this.pending.delete(reply.id);
    if (reply.kind === "result") pending?.resolve(reply.value as never);
    else pending?.reject(new Error(reply.message));
    if (this.pending.size > 0) return;
    this.idleTimer = setTimeout(() => {
      const worker = this.worker;
      this.stop(new Error("Session insights worker was idle"));
      void worker?.terminate();
    }, IDLE_TIMEOUT_MS);
    this.idleTimer.unref();
  }

  private stopIfCurrent(worker: Worker, error: Error): void {
    if (this.worker === worker) this.stop(error);
  }

  private stop(error: Error): void {
    this.worker = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const pending of waiting) pending.reject(error);
  }
}
