import { readFile, stat } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import { parentPort, workerData } from "node:worker_threads";
import type { SessionInsights, SessionRequestFilter } from "@getpaseo/protocol/session-insights";
import {
  parsePromptCacheJournal,
  type PromptCacheJournalHistory,
} from "../prompt-cache-journal.js";
import { ChatIndex } from "./chat-index.js";
import { listSessionRequests, type SessionRequests } from "./requests.js";
import { summarizeSession, type SummaryScope } from "./summarize.js";

interface AgentSource {
  agentId: string;
  journalFile: string;
  /** The requests on the agent's snapshot, for an agent nothing was journaled for yet. */
  snapshot: PromptCacheJournalHistory;
}

export type InsightsTask = AgentSource &
  SummaryScope &
  (
    | {
        kind: "summary";
        maxSlots: number;
        utcOffsetMinutes?: number;
        busy: boolean;
      }
    | { kind: "requests"; filter: SessionRequestFilter; limit: number }
  );

export interface InsightsResults {
  summary: SessionInsights | null;
  requests: SessionRequests;
}

export type InsightsReply =
  | { id: number; kind: "result"; value: InsightsResults[InsightsTask["kind"]] }
  | { id: number; kind: "error"; message: string };

export interface InsightsWorkerData {
  databaseFile: string;
  /** How long one summary may read a chat before it answers with the part it has. */
  readBudgetMs: number;
}

/** Sessions whose chat and journal stay parsed, so zooming does not read them again. */
const MAX_CACHED_AGENTS = 4;

interface CachedAgent {
  chat: ChatIndex;
  journal: { size: number; history: PromptCacheJournalHistory } | null;
}

class InsightsWorker {
  private database: DatabaseSync | null = null;
  private readonly agents = new Map<string, CachedAgent>();

  constructor(private readonly options: InsightsWorkerData) {}

  async run(task: InsightsTask): Promise<InsightsResults[InsightsTask["kind"]]> {
    const agent = this.agent(task.agentId);
    const history = await this.history(agent, task);
    if (task.kind === "requests") return listSessionRequests({ ...task, history });
    await this.readChat(agent.chat);
    const { startMs, events, readFromMs } = agent.chat.snapshot();
    return summarizeSession({
      ...task,
      record: {
        requests: history.requests,
        compactions: history.compactions,
        events,
        chatStartMs: startMs,
        readFromMs,
      },
      nowMs: Date.now(),
      label: (event) => agent.chat.label(event),
    });
  }

  private agent(agentId: string): CachedAgent {
    const cached = this.agents.get(agentId) ?? {
      chat: new ChatIndex(this.open(), agentId),
      journal: null,
    };
    // Last used goes last, so the first is the one to drop.
    this.agents.delete(agentId);
    this.agents.set(agentId, cached);
    const [oldest] = this.agents.keys();
    if (this.agents.size > MAX_CACHED_AGENTS && oldest) this.agents.delete(oldest);
    return cached;
  }

  private open(): DatabaseSync {
    if (!this.database) {
      const sqlite = process.getBuiltinModule("node:sqlite");
      this.database = new sqlite.DatabaseSync(this.options.databaseFile, {
        readOnly: true,
        timeout: 5_000,
      });
    }
    return this.database;
  }

  private async history(agent: CachedAgent, task: AgentSource): Promise<PromptCacheJournalHistory> {
    const size = await stat(task.journalFile).then(
      (stats) => stats.size,
      () => null,
    );
    if (size === null) return task.snapshot;
    if (agent.journal?.size !== size) {
      const text = await readFile(task.journalFile, "utf8");
      agent.journal = { size, history: parsePromptCacheJournal(text) };
    }
    return agent.journal.history;
  }

  private async readChat(chat: ChatIndex): Promise<void> {
    const deadline = performance.now() + this.options.readBudgetMs;
    chat.refresh();
    while (chat.readOlder() && performance.now() < deadline) await nextTurn();
  }
}

const port = parentPort;
if (port) {
  const worker = new InsightsWorker(workerData as InsightsWorkerData);
  port.on("message", ({ id, task }: { id: number; task: InsightsTask }) => {
    void worker.run(task).then(
      (value) => port.postMessage({ id, kind: "result", value } satisfies InsightsReply),
      (error: unknown) =>
        port.postMessage({
          id,
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        } satisfies InsightsReply),
    );
  });
}
