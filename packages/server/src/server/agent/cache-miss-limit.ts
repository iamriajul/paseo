// cache-miss-limit.ts: stops an agent whose prompt cache misses ran away.
//
// Every miss writes the agent's whole context again at full price, and an agent nobody watches can
// go on missing for days. Once its uncleared misses pass the host's limit, the agent is stopped,
// compacted once while the last miss has its cache warm, and blocked: `AgentManager` refuses every
// request for it until the user clears the count in the app. The block is part of the agent's
// saved prompt cache state, so a daemon restart keeps it.
import type { Logger } from "pino";
import {
  CACHE_AUTO_COMPACT_PROMPT,
  type PromptCacheMissBlock,
} from "@getpaseo/protocol/agent-cache-warm";
import type { AgentManager } from "./agent-manager.js";
import { sendPreparedPromptToAgent } from "./agent-prompt.js";
import type { AgentStorage } from "./agent-storage.js";

/** Wire code of the refusal, so a client can tell it from any other failed send. */
export const CACHE_MISS_BLOCKED_ERROR_CODE = "cache_miss_limit";

/** A compaction of a 1M context takes minutes; past this the agent is closed without one. */
const COMPACTION_TIMEOUT_MS = 10 * 60_000;

/** What a sender and a subscribed parent read. Agents see it too, so it says not to retry. */
export function describeCacheMissBlock(block: PromptCacheMissBlock): string {
  return (
    `Paseo stopped this agent because it missed its prompt cache ${block.misses} times, over this host's limit of ${block.limit}. ` +
    "Each miss sends its whole context again at full price. " +
    "Nothing can be sent to it until the user presses Clear in its chat in the Paseo app. " +
    "Do not retry: only the user can lift this."
  );
}

export class AgentCacheMissBlockedError extends Error {
  readonly code = CACHE_MISS_BLOCKED_ERROR_CODE;
  readonly agentId: string;

  constructor(agentId: string, block: PromptCacheMissBlock) {
    super(describeCacheMissBlock(block));
    this.name = "AgentCacheMissBlockedError";
    this.agentId = agentId;
  }
}

interface CacheMissLimitDependencies {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  /** The host's limit, or null while it is off; read on every miss so a change applies at once. */
  limit(): number | null;
  logger: Logger;
  sendPrompt?: typeof sendPreparedPromptToAgent;
  compactionTimeoutMs?: number;
}

export class CacheMissLimit {
  private readonly deps: CacheMissLimitDependencies;
  private readonly enforcing = new Map<string, Promise<void>>();

  constructor(deps: CacheMissLimitDependencies) {
    this.deps = deps;
  }

  limit(): number | null {
    return this.deps.limit();
  }

  /** The agent was just blocked: stop it, compact it once, then stop its process. */
  enforce(agentId: string): Promise<void> {
    return this.runOnce(agentId, async (block) => {
      this.deps.logger.warn(
        { agentId, misses: block.misses, limit: block.limit },
        "Cache miss limit passed; stopping and blocking the agent",
      );
      if (!(await this.stopTurn(agentId)) || !this.isBlockedBy(agentId, block)) return;
      const compacted = await this.compact(agentId).catch((error: unknown) => {
        this.deps.logger.warn({ err: error, agentId }, "Compacting the blocked agent failed");
        return false;
      });
      if (compacted) this.deps.agentManager.markMissBlockCompacted(agentId, block.at);
    });
  }

  /**
   * The provider woke a blocked agent by itself: a background task, or its own timer. Its process
   * should already be gone, so this only happens when something opened it again.
   */
  stopSelfStartedTurn(agentId: string): Promise<void> {
    return this.runOnce(agentId, async () => {
      await this.stopTurn(agentId);
    });
  }

  /** Resolves once nothing is being enforced for the agent. */
  async settled(agentId: string): Promise<void> {
    await this.enforcing.get(agentId);
  }

  private runOnce(
    agentId: string,
    step: (block: PromptCacheMissBlock) => Promise<void>,
  ): Promise<void> {
    const running = this.enforcing.get(agentId);
    if (running) return running;
    const block = this.deps.agentManager.getMissBlock(agentId);
    if (!block) return Promise.resolve();
    const task = step(block)
      .then(() => this.deps.agentManager.closeBlockedRuntime(agentId))
      .catch((error: unknown) => {
        this.deps.logger.error({ err: error, agentId }, "Could not fully stop a blocked agent");
      })
      .finally(() => this.enforcing.delete(agentId));
    this.enforcing.set(agentId, task);
    return task;
  }

  private isBlockedBy(agentId: string, block: PromptCacheMissBlock): boolean {
    return this.deps.agentManager.getMissBlock(agentId)?.at === block.at;
  }

  /** False when the provider refused the stop; closing its process still ends the turn. */
  private async stopTurn(agentId: string): Promise<boolean> {
    try {
      return (await this.deps.agentManager.cancelAgentRun(agentId)).status !== "refused";
    } catch (error) {
      this.deps.logger.warn({ err: error, agentId }, "Stopping the blocked agent's turn failed");
      return false;
    }
  }

  private async compact(agentId: string): Promise<boolean> {
    const { agentManager, agentStorage, logger } = this.deps;
    const send = this.deps.sendPrompt ?? sendPreparedPromptToAgent;
    const startedAt = new Date().toISOString();
    const compactedSince = () => {
      const at = agentManager.getAgent(agentId)?.promptCache?.compactions?.at(-1)?.at;
      return at !== undefined && at >= startedAt;
    };
    const signal = AbortSignal.timeout(this.deps.compactionTimeoutMs ?? COMPACTION_TIMEOUT_MS);
    // Raced against every step: a provider that never answers must not keep the process open.
    let giveUp!: () => void;
    const timedOut = new Promise<void>((resolve) => {
      giveUp = resolve;
    });
    // Codex compacts beside the turn, so only the compaction itself tells that it ended.
    let recorded!: () => void;
    const compacted = new Promise<void>((resolve) => {
      recorded = resolve;
    });
    const unsubscribe = agentManager.subscribe(
      () => {
        if (compactedSince()) recorded();
      },
      { agentId, replayState: false },
    );
    const run = async () => {
      const sent = await send({
        agentManager,
        agentStorage,
        agentId,
        prompt: CACHE_AUTO_COMPACT_PROMPT,
        unarchive: false,
        logger,
        // A warm-up turn: it raises no attention and tells no subscribed parent it finished.
        runOptions: { isWarmPing: true, missLimitCompaction: true },
      });
      if (sent.disposition === "turn_started") {
        await sent.started;
        await agentManager.waitForAgentEvent(agentId, { waitForActive: true, signal });
      } else if (sent.disposition !== "skipped") {
        await compacted;
      }
    };
    signal.addEventListener("abort", giveUp, { once: true });
    try {
      await Promise.race([run(), timedOut]);
      return compactedSince();
    } finally {
      signal.removeEventListener("abort", giveUp);
      unsubscribe();
    }
  }
}
