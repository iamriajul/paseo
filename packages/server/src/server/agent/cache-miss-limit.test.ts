import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
  DEFAULT_CACHE_WARM_PING_PROMPT,
  type PromptCacheRequestTokens,
} from "@getpaseo/protocol/agent-cache-warm";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTempDirSync, removeTempDirSync } from "../../test-utils/temp-dir.js";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { AgentManager, type ManagedAgent } from "./agent-manager.js";
import {
  createAgentMessageDelivery,
  createMemoryAgentMessageQueueStore,
  type AgentMessageDelivery,
} from "./agent-messages/index.js";
import {
  sendPreparedPromptToAgent,
  sendPromptToAgent,
  waitForQueuedRunStart,
} from "./agent-prompt.js";
import { AgentRateLimitAutoResumeManager } from "./agent-rate-limit-auto-resume.js";
import type {
  AgentClient,
  AgentPersistenceHandle,
  AgentPromptInput,
  AgentSession,
  AgentStreamEvent,
} from "./agent-sdk-types.js";
import { AgentStorage } from "./agent-storage.js";
import { AgentCacheMissBlockedError, CacheMissLimit } from "./cache-miss-limit.js";
import { isRestartResumeEligible } from "./restart-recovery/eligibility.js";

const HIT: PromptCacheRequestTokens = {
  readTokens: 300_000,
  writeTokens: 100,
  uncachedTokens: 0,
  writeTtl: "5m",
};
const MISS: PromptCacheRequestTokens = {
  readTokens: 0,
  writeTokens: 300_100,
  uncachedTokens: 0,
  writeTtl: "5m",
};
/** GPT and Gemini through Claude Code: no cache fields at all. */
const NO_CACHE: PromptCacheRequestTokens = {
  readTokens: 0,
  writeTokens: 0,
  uncachedTokens: 300_100,
};

/** Stands in for the Claude process: every prompt it is handed is a request it would send. */
class FakeClaudeSession implements AgentSession {
  readonly provider = "claude";
  readonly id: string;
  readonly capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: false,
    supportsToolInvocations: true,
    supportsRewindConversation: false,
    supportsRewindFiles: false,
    supportsRewindBoth: false,
    supportsNativeFork: true,
  };
  readonly requests: string[] = [];
  compaction: "works" | "fails" | "never starts" = "works";
  closed = false;
  interrupts = 0;
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();
  private activeTurnId: string | null = null;
  private turns = 0;

  constructor(id: string) {
    this.id = id;
  }

  emit(event: AgentStreamEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  request(tokens: PromptCacheRequestTokens): void {
    this.emit({ type: "usage_updated", provider: "claude", usage: { requestCache: tokens } });
  }

  /** A turn Claude Code starts by itself, such as a background task's report. */
  wakeItself(): void {
    this.activeTurnId = `autonomous-${++this.turns}`;
    this.emit({ type: "turn_started", provider: "claude", turnId: this.activeTurnId });
  }

  endTurn(): void {
    const turnId = this.activeTurnId ?? undefined;
    this.activeTurnId = null;
    this.emit({ type: "turn_completed", provider: "claude", turnId });
  }

  async run() {
    return { sessionId: this.id, finalText: "", timeline: [] };
  }

  async startTurn(prompt: AgentPromptInput) {
    const text = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
    this.requests.push(text);
    if (text === "/compact" && this.compaction === "never starts") await new Promise(() => {});
    const turnId = `turn-${++this.turns}`;
    this.activeTurnId = turnId;
    setTimeout(() => {
      this.emit({ type: "turn_started", provider: "claude", turnId });
      if (text !== "/compact") return;
      if (this.compaction === "works") {
        this.emit({
          type: "timeline",
          provider: "claude",
          turnId,
          item: { type: "compaction", status: "completed", trigger: "manual" },
        });
      }
      this.endTurn();
    }, 0);
    return { turnId };
  }

  async steerActiveTurn(prompt: AgentPromptInput) {
    this.requests.push(typeof prompt === "string" ? prompt : JSON.stringify(prompt));
    return { status: "accepted" as const };
  }

  async warmPromptCache() {
    this.requests.push("fork warm-up");
    return HIT;
  }

  async forkNativeSession() {
    this.requests.push("native fork");
    return { sessionId: randomUUID() };
  }

  subscribe(callback: (event: AgentStreamEvent) => void) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  async interrupt() {
    this.interrupts++;
    const turnId = this.activeTurnId ?? undefined;
    this.activeTurnId = null;
    this.emit({ type: "turn_canceled", provider: "claude", reason: "interrupted", turnId });
  }

  async close() {
    this.closed = true;
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {}

  async getRuntimeInfo() {
    return { provider: "claude", sessionId: this.id, model: "claude-opus-5-6", modeId: null };
  }

  async getAvailableModes() {
    return [];
  }

  async getCurrentMode() {
    return null;
  }

  async setMode() {}

  getPendingPermissions() {
    return [];
  }

  async respondToPermission() {}

  describePersistence(): AgentPersistenceHandle {
    return { provider: "claude", sessionId: this.id };
  }
}

interface Daemon {
  manager: AgentManager;
  storage: AgentStorage;
  limit: CacheMissLimit;
  delivery: AgentMessageDelivery;
  sessions: FakeClaudeSession[];
}

function openDaemon(
  dir: string,
  policy: { limit: number | null; compactionTimeoutMs?: number },
): Daemon {
  const logger = createTestLogger();
  const storage = new AgentStorage(join(dir, "agents"), logger);
  const sessions: FakeClaudeSession[] = [];
  const open = (id: string) => {
    const session = new FakeClaudeSession(id);
    sessions.push(session);
    return session;
  };
  const client = {
    provider: "claude",
    capabilities: new FakeClaudeSession("capabilities").capabilities,
    isAvailable: async () => true,
    createSession: async () => open(randomUUID()),
    resumeSession: async (handle: AgentPersistenceHandle) => open(handle.sessionId),
  } as unknown as AgentClient;
  const manager = new AgentManager({ clients: { claude: client }, registry: storage, logger });
  const limit = new CacheMissLimit({
    agentManager: manager,
    agentStorage: storage,
    limit: () => policy.limit,
    compactionTimeoutMs: policy.compactionTimeoutMs,
    logger,
  });
  manager.setCacheMissLimit(limit);
  const delivery = createAgentMessageDelivery({
    store: createMemoryAgentMessageQueueStore(),
    isRunning: (id) => manager.hasInFlightRun(id),
    onStop: (notify) => manager.onStop(notify),
    assertAcceptsPrompts: (id) => manager.assertAcceptsPrompts(id),
    dispatch: async (batch) => {
      const sent = await sendPreparedPromptToAgent({
        agentManager: manager,
        agentStorage: storage,
        agentId: batch.recipientId,
        prompt: batch.prompt,
        idleOnly: batch.idleOnly,
        admit: batch.admit,
        activeTurnBehavior: batch.activeTurnBehavior,
        replaceRunning: batch.replaceRunning,
        unarchive: batch.unarchive,
        logger,
      });
      if (sent.disposition === "turn_started") {
        await waitForQueuedRunStart(manager, batch.recipientId, sent.started);
      }
      return sent.disposition;
    },
    onError: () => {},
    schedule: (_delayMs, callback) => {
      const timer = setTimeout(callback, 0);
      return () => clearTimeout(timer);
    },
  });
  onTestFinished(async () => {
    await delivery.close();
    await manager.flush();
  });
  return { manager, storage, limit, delivery, sessions };
}

function createHome(): string {
  const dir = createTempDirSync("cache-miss-limit-", { cleanup: "manual" });
  onTestFinished(() => removeTempDirSync(dir));
  return dir;
}

async function startAgent(daemon: Daemon, dir: string) {
  const agent = await daemon.manager.createAgent(
    { provider: "claude", cwd: dir, model: "claude-opus-5-6" },
    undefined,
    { workspaceId: "workspace-1" },
  );
  return { agentId: agent.id, session: daemon.sessions.at(-1)! };
}

async function startTurn(daemon: Daemon, agentId: string, prompt = "work") {
  const { disposition, ...sent } = await sendPreparedPromptToAgent({
    agentManager: daemon.manager,
    agentStorage: daemon.storage,
    agentId,
    prompt,
    logger: createTestLogger(),
  });
  expect(disposition).toBe("turn_started");
  if ("started" in sent) await sent.started;
}

/** Runs one turn whose requests miss `misses` times after a first hit. */
async function missTimes(
  daemon: Daemon,
  agentId: string,
  session: FakeClaudeSession,
  misses: number,
) {
  await startTurn(daemon, agentId);
  session.request(HIT);
  for (let miss = 0; miss < misses; miss++) session.request(MISS);
  await vi.waitFor(() => {
    const totals = daemon.manager.getAgent(agentId)?.promptCache?.totals;
    if (daemon.manager.getAgent(agentId)) expect(totals?.misses ?? 0).toBeGreaterThan(0);
  });
}

/** An agent the limit of 2 has stopped, compacted and closed. */
async function blockedAgent() {
  const dir = createHome();
  const daemon = openDaemon(dir, { limit: 2 });
  const { agentId, session } = await startAgent(daemon, dir);
  await missTimes(daemon, agentId, session, 3);
  await vi.waitFor(() => expect(session.closed).toBe(true));
  await daemon.limit.settled(agentId);
  await daemon.manager.flush();
  return { dir, daemon, agentId, session };
}

const requestsOf = (daemon: Daemon) => daemon.sessions.flatMap((session) => session.requests);

describe("passing the limit", () => {
  test("stops the turn, compacts once and closes the process", async () => {
    const { daemon, agentId, session } = await blockedAgent();

    expect(session.interrupts).toBe(1);
    expect(session.requests).toEqual(["work", "/compact"]);
    const record = await daemon.storage.get(agentId);
    expect(record?.promptCache?.missBlock).toMatchObject({ misses: 3, limit: 2, compacted: true });
    expect(record?.requiresAttention).toBe(true);
  });

  test("runs on at the limit itself", async () => {
    const dir = createHome();
    const daemon = openDaemon(dir, { limit: 2 });
    const { agentId, session } = await startAgent(daemon, dir);
    await missTimes(daemon, agentId, session, 2);
    await vi.waitFor(() =>
      expect(daemon.manager.getAgent(agentId)?.promptCache?.totals?.misses).toBe(2),
    );

    expect(daemon.manager.getMissBlock(agentId)).toBeNull();
    expect(session.interrupts).toBe(0);
  });

  test("blocks the agent even when the compaction fails", async () => {
    const dir = createHome();
    const daemon = openDaemon(dir, { limit: 2 });
    const { agentId, session } = await startAgent(daemon, dir);
    session.compaction = "fails";
    await missTimes(daemon, agentId, session, 3);
    await vi.waitFor(() => expect(session.closed).toBe(true));
    await daemon.manager.flush();

    const block = (await daemon.storage.get(agentId))?.promptCache?.missBlock;
    expect(block).toMatchObject({ misses: 3 });
    expect(block?.compacted).toBeUndefined();
  });

  test("closes the process when the compaction never starts", async () => {
    const dir = createHome();
    const daemon = openDaemon(dir, { limit: 2, compactionTimeoutMs: 50 });
    const { agentId, session } = await startAgent(daemon, dir);
    session.compaction = "never starts";
    await missTimes(daemon, agentId, session, 3);

    await vi.waitFor(() => expect(session.closed).toBe(true));
    await daemon.limit.settled(agentId);
    await daemon.manager.flush();
    expect((await daemon.storage.get(agentId))?.promptCache?.missBlock).toMatchObject({
      misses: 3,
    });
  });

  test("leaves agents alone while the setting is off", async () => {
    const dir = createHome();
    const daemon = openDaemon(dir, { limit: null });
    const { agentId, session } = await startAgent(daemon, dir);
    await missTimes(daemon, agentId, session, 9);
    await vi.waitFor(() =>
      expect(daemon.manager.getAgent(agentId)?.promptCache?.totals?.misses).toBe(9),
    );
    expect(daemon.manager.getMissBlock(agentId)).toBeNull();
  });

  test("never counts requests that have no prompt cache", async () => {
    const dir = createHome();
    const daemon = openDaemon(dir, { limit: 2 });
    const { agentId, session } = await startAgent(daemon, dir);
    await startTurn(daemon, agentId);
    for (let request = 0; request < 20; request++) session.request(NO_CACHE);
    await vi.waitFor(() =>
      expect(daemon.manager.getAgent(agentId)?.promptCache?.history?.length).toBe(20),
    );
    expect(daemon.manager.getMissBlock(agentId)).toBeNull();
  });
});

describe("a blocked agent sends nothing", () => {
  const logger = createTestLogger();

  test("a user's message is refused with the typed error", async () => {
    const { daemon, agentId } = await blockedAgent();
    const before = requestsOf(daemon);
    const refused = sendPromptToAgent({
      agentMessages: daemon.delivery,
      agentManager: daemon.manager,
      agentStorage: daemon.storage,
      agentId,
      prompt: "carry on",
      logger,
    });
    await expect(refused).rejects.toBeInstanceOf(AgentCacheMissBlockedError);
    await expect(refused).rejects.toThrow(/missed its prompt cache 3 times.*only the user/s);
    expect(requestsOf(daemon)).toEqual(before);
  });

  test("another agent's message and a queued message are refused and not saved", async () => {
    const { daemon, agentId } = await blockedAgent();
    const before = requestsOf(daemon);
    for (const source of [{ kind: "agent-message" as const, agentId: "parent" }, undefined]) {
      await expect(
        daemon.delivery.enqueue({ recipientId: agentId, text: "more work", source }),
      ).rejects.toBeInstanceOf(AgentCacheMissBlockedError);
    }
    expect((await daemon.delivery.list(agentId)).items).toEqual([]);
    expect(requestsOf(daemon)).toEqual(before);
  });

  test("a finish notification and a PR update are kept, held, and not retried", async () => {
    const { daemon, agentId } = await blockedAgent();
    const before = requestsOf(daemon);
    const refusals = vi.spyOn(daemon.manager, "assertAcceptsPrompts");
    await daemon.delivery.enqueue({
      recipientId: agentId,
      text: "child finished",
      source: { kind: "agent-notification", agentId: "child", event: "finished" },
      activeTurnBehavior: "steer",
    });
    await daemon.delivery.enqueue({
      recipientId: agentId,
      text: "checks passed",
      source: { kind: "change-request-update", url: "https://example.com/pr/1" },
    });
    await vi.waitFor(async () => expect((await daemon.delivery.list(agentId)).held).toBe(true));
    const attempts = refusals.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(refusals.mock.calls.length).toBe(attempts);
    expect((await daemon.delivery.list(agentId)).items).toHaveLength(2);
    expect(requestsOf(daemon)).toEqual(before);
  });

  test("a message already queued when the limit is passed stays queued", async () => {
    const dir = createHome();
    const daemon = openDaemon(dir, { limit: 2 });
    const { agentId, session } = await startAgent(daemon, dir);
    await startTurn(daemon, agentId);
    await daemon.delivery.enqueue({ recipientId: agentId, text: "queued before" });
    session.request(HIT);
    for (let miss = 0; miss < 3; miss++) session.request(MISS);
    await vi.waitFor(() => expect(session.closed).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(requestsOf(daemon)).toEqual(["work", "/compact"]);
    expect((await daemon.delivery.list(agentId)).items.map((item) => item.text)).toEqual([
      "queued before",
    ]);
  });

  test("a rate-limit auto-resume gives up", async () => {
    const { dir, daemon, agentId } = await blockedAgent();
    await ensureAgentLoaded(agentId, {
      agentManager: daemon.manager,
      agentStorage: daemon.storage,
      logger,
    });
    const before = requestsOf(daemon);
    const resume = new AgentRateLimitAutoResumeManager({
      agentManager: daemon.manager,
      agentStorage: daemon.storage,
      daemonConfigStore: {
        get: () => ({ autoResumeOnRateLimit: true }) as ReturnType<DaemonConfigStore["get"]>,
      },
      logger,
      paseoHome: dir,
    });
    onTestFinished(() => resume.cancelAll());
    const trigger = vi.spyOn(resume, "triggerResume");
    expect(resume.scheduleAt(agentId, new Date(Date.now() + 5))).toBe(true);

    await vi.waitFor(() => expect(trigger).toHaveBeenCalledTimes(1));
    expect(await trigger.mock.results[0]!.value).toMatchObject({
      resumed: false,
      reason: expect.stringContaining("missed its prompt cache"),
    });
    expect(resume.hasPending(agentId)).toBe(false);
    expect(requestsOf(daemon)).toEqual(before);
  });

  test("a warm-up ping and a warm-up fork do not go out", async () => {
    const { daemon, agentId } = await blockedAgent();
    const deps = { agentManager: daemon.manager, agentStorage: daemon.storage, logger };
    await expect(
      sendPreparedPromptToAgent({
        ...deps,
        agentId,
        prompt: DEFAULT_CACHE_WARM_PING_PROMPT,
        replaceRunning: false,
        runOptions: { isWarmPing: true },
      }),
    ).rejects.toBeInstanceOf(AgentCacheMissBlockedError);
    await ensureAgentLoaded(agentId, deps);
    await expect(daemon.manager.warmPromptCache(agentId)).rejects.toBeInstanceOf(
      AgentCacheMissBlockedError,
    );
    expect(requestsOf(daemon)).toEqual(["work", "/compact"]);
  });

  test("it cannot be forked or asked a side question", async () => {
    const { daemon, agentId } = await blockedAgent();
    await ensureAgentLoaded(agentId, {
      agentManager: daemon.manager,
      agentStorage: daemon.storage,
      logger,
    });
    await expect(
      daemon.manager.nativeForkAgent({ sourceAgentId: agentId, boundaryMessageId: "m" }),
    ).rejects.toBeInstanceOf(AgentCacheMissBlockedError);
    await expect(
      daemon.manager.openSideQuestion({ sourceAgentId: agentId }),
    ).rejects.toBeInstanceOf(AgentCacheMissBlockedError);
    expect(requestsOf(daemon)).toEqual(["work", "/compact"]);
  });

  test("a direct run or steer below the send functions is refused too", async () => {
    const { daemon, agentId } = await blockedAgent();
    await ensureAgentLoaded(agentId, {
      agentManager: daemon.manager,
      agentStorage: daemon.storage,
      logger,
    });
    await expect(daemon.manager.runAgent(agentId, "scheduled run")).rejects.toBeInstanceOf(
      AgentCacheMissBlockedError,
    );
    await expect(daemon.manager.replaceAgentRun(agentId, "replacement")).rejects.toBeInstanceOf(
      AgentCacheMissBlockedError,
    );
    expect(requestsOf(daemon)).toEqual(["work", "/compact"]);
  });

  test("a turn the provider starts by itself is interrupted and its process closed", async () => {
    const { daemon, agentId } = await blockedAgent();
    await ensureAgentLoaded(agentId, {
      agentManager: daemon.manager,
      agentStorage: daemon.storage,
      logger,
    });
    const reopened = daemon.sessions.at(-1)!;
    expect(reopened.closed).toBe(false);
    reopened.wakeItself();

    await vi.waitFor(() => expect(reopened.closed).toBe(true));
    expect(reopened.interrupts).toBe(1);
    expect(reopened.requests).toEqual([]);
  });

  test("the block survives a daemon restart, which does not resume the agent", async () => {
    const { dir, agentId } = await blockedAgent();
    const restarted = openDaemon(dir, { limit: 2 });
    await restarted.storage.initialize();

    const record = await restarted.storage.get(agentId);
    expect(
      isRestartResumeEligible({
        record: { ...record!, lastStatus: "running" },
        liveWarmPing: false,
        workspaceArchived: false,
      }),
    ).toBe(false);
    await expect(
      sendPreparedPromptToAgent({
        agentManager: restarted.manager,
        agentStorage: restarted.storage,
        agentId,
        prompt: "Resume working.",
        logger,
      }),
    ).rejects.toBeInstanceOf(AgentCacheMissBlockedError);
    expect(restarted.sessions).toEqual([]);
  });
});

describe("clearing", () => {
  test("lifts a stopped agent's block without opening its provider", async () => {
    const { daemon, agentId } = await blockedAgent();
    expect(daemon.manager.getAgent(agentId)).toBeNull();
    const opened = daemon.sessions.length;
    const published: ManagedAgent[] = [];
    daemon.manager.subscribe(
      (event) => {
        if (event.type === "agent_state") published.push(event.agent);
      },
      { agentId, replayState: false },
    );

    expect(await daemon.manager.clearPromptCacheMisses(agentId)).toBe(true);

    // Clients replace the agent with this update, so it has to carry its cache state.
    expect(published.at(-1)?.promptCache).toMatchObject({
      totals: { misses: 3 },
      missesCleared: { misses: 3 },
    });

    expect(daemon.sessions).toHaveLength(opened);
    const record = await daemon.storage.get(agentId);
    expect(record?.promptCache?.missBlock).toBeUndefined();
    expect(record?.promptCache?.missesCleared?.misses).toBe(3);
    expect(record?.requiresAttention).toBe(false);
    await startTurn(daemon, agentId, "again");
    expect(daemon.sessions.at(-1)?.requests).toEqual(["again"]);
  });

  test("lifts the block, counts from zero, and blocks again at the next excess", async () => {
    const { daemon, agentId } = await blockedAgent();
    await ensureAgentLoaded(agentId, {
      agentManager: daemon.manager,
      agentStorage: daemon.storage,
      logger: createTestLogger(),
    });
    // Reading the chat is not a way out.
    await daemon.manager.clearAgentAttention(agentId);
    expect(daemon.manager.getAgent(agentId)?.attention.requiresAttention).toBe(true);

    expect(await daemon.manager.clearPromptCacheMisses(agentId)).toBe(true);
    expect(daemon.manager.getAgent(agentId)?.attention.requiresAttention).toBe(false);
    const session = daemon.sessions.at(-1)!;
    await startTurn(daemon, agentId, "again");
    expect(session.requests).toEqual(["again"]);
    // The first request after the compaction writes the summary, so it is no miss.
    session.request(MISS);
    session.request(MISS);
    session.request(MISS);
    await vi.waitFor(() =>
      expect(daemon.manager.getAgent(agentId)?.promptCache?.totals?.misses).toBe(5),
    );
    expect(daemon.manager.getMissBlock(agentId)).toBeNull();

    session.request(MISS);
    await vi.waitFor(() => expect(session.closed).toBe(true));
    await daemon.manager.flush();
    expect((await daemon.storage.get(agentId))?.promptCache?.missBlock).toMatchObject({
      misses: 3,
    });
  });
});

describe("agents from before the limit", () => {
  test("start counting at the misses they already have", async () => {
    const dir = createHome();
    const policy: { limit: number | null } = { limit: null };
    const old = openDaemon(dir, policy);
    const { agentId, session } = await startAgent(old, dir);
    await missTimes(old, agentId, session, 5);
    await vi.waitFor(() =>
      expect(old.manager.getAgent(agentId)?.promptCache?.totals?.misses).toBe(5),
    );
    session.endTurn();
    await old.manager.closeAgent(agentId);
    const record = (await old.storage.get(agentId))!;
    const { missLimitBase: _base, ...promptCache } = record.promptCache!;
    await old.storage.upsert({
      ...record,
      promptCache: { ...promptCache, totals: { requests: 60, hits: 3, misses: 57 } },
    });

    policy.limit = 2;
    const upgraded = openDaemon(dir, policy);
    await startTurn(upgraded, agentId, "after the update");
    const resumed = upgraded.sessions.at(-1)!;
    resumed.request(MISS);
    resumed.request(MISS);
    await vi.waitFor(() =>
      expect(upgraded.manager.getAgent(agentId)?.promptCache?.totals?.misses).toBe(59),
    );
    expect(upgraded.manager.getMissBlock(agentId)).toBeNull();

    resumed.request(MISS);
    await vi.waitFor(() => expect(resumed.closed).toBe(true));
  });
});
