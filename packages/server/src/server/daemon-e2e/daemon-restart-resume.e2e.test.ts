import { AgentStorage } from "../agent/agent-storage.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  agentMessageQueueSchema,
  createSqliteAgentMessageQueueStore,
} from "../agent/agent-messages/index.js";
import {
  agentSubscriptionsSchema,
  createSqliteAgentSubscriptionStore,
} from "../agent/agent-subscriptions/index.js";
import { openDaemonDatabase } from "../database/index.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { ownerRequest } from "../test-utils/owner-request.js";
import type { PersistenceHandle } from "@getpaseo/protocol/messages";

function tmpCwd(): string {
  return mkdtempSync(path.join(tmpdir(), "daemon-restart-resume-"));
}

describe("daemon restart resume", () => {
  let ctx: DaemonTestContext;

  beforeEach(async () => {
    ctx = await createDaemonTestContext();
  });

  afterEach(async () => {
    await ctx.cleanup();
  }, 60_000);

  test("Codex agent survives daemon restart with persistence handle", async () => {
    const cwd = tmpCwd();
    const marker = `DAEMON_RESTART_MARKER_${Date.now()}`;
    try {
      const agent = await ctx.client.createAgent({
        provider: "codex",
        cwd,
        title: "Daemon Restart Test Agent",
        modeId: "full-access",
      });

      await ctx.client.sendMessage(
        agent.id,
        `Remember this marker string for a test: "${marker}".`,
      );

      const afterRemember = await ctx.client.waitForFinish(agent.id, 5_000);
      expect(afterRemember.status).toBe("idle");
      expect(afterRemember.final?.persistence).toBeTruthy();
      expect(afterRemember.final!.persistence!.metadata).toMatchObject({ marker });

      const handle = afterRemember.final!.persistence as PersistenceHandle;

      await ctx.cleanup();
      ctx = await createDaemonTestContext();

      const resumed = await ctx.client.resumeAgent(handle);
      await ctx.client.sendMessage(
        resumed.id,
        "What was the marker string I asked you to remember earlier?",
      );

      const afterRecall = await ctx.client.waitForFinish(resumed.id, 5_000);
      expect(afterRecall.status).toBe("idle");
      expect(afterRecall.final?.persistence).toBeTruthy();
      expect(afterRecall.final!.persistence!.metadata).toMatchObject({ marker });

      await ctx.client.deleteAgent(resumed.id);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 30_000);
});

// These run in separate OS processes so SIGKILL cannot invoke daemon shutdown hooks.
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import type { FinishSubscriptionDaemonStart } from "../test-utils/finish-subscription-daemon.js";

interface FixtureDaemon {
  ownerEndpoint: string | undefined;
  port: number;
  paseoHome: string;
  cwd: string;
}
type FixtureMessage = { loaded: true } | { prompt: string } | FixtureDaemon;

/** Forks a fixture process. It loads the daemon's modules at once and creates its daemon on `start`. */
function forkFixture(root: string) {
  const child = fork(
    fileURLToPath(new URL("../test-utils/finish-subscription-daemon.ts", import.meta.url)),
    [root],
    {
      execArgv: ["--conditions=source", "--import", "tsx"],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  let output = "";
  child.stdout?.on("data", (data) => {
    output += data;
  });
  child.stderr?.on("data", (data) => {
    output += data;
  });
  const exited = once(child, "exit").then(([code]): never => {
    throw new Error(`Fixture exited ${code}: ${output}`);
  });
  exited.catch(() => undefined);
  const loaded = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<FixtureDaemon>();
  const prompts: string[] = [];
  const promptWaiters = new Set<{
    matches(prompt: string): boolean;
    resolve(prompt: string): void;
  }>();
  child.on("message", (message: FixtureMessage) => {
    if ("loaded" in message) loaded.resolve();
    else if ("prompt" in message) {
      prompts.push(message.prompt);
      for (const waiter of promptWaiters) {
        if (!waiter.matches(message.prompt)) continue;
        promptWaiters.delete(waiter);
        waiter.resolve(message.prompt);
      }
    } else ready.resolve(message);
  });
  /** Resolves once an agent of this process's daemon starts a turn with a matching prompt. */
  async function prompt(matches: (prompt: string) => boolean): Promise<string> {
    const seen = prompts.find(matches);
    if (seen !== undefined) return seen;
    const waiter = Promise.withResolvers<string>();
    promptWaiters.add({ matches, resolve: waiter.resolve });
    return Promise.race([waiter.promise, exited]);
  }
  return {
    child,
    loaded: Promise.race([loaded.promise, exited]),
    async start(
      settings: FinishSubscriptionDaemonStart["settings"] = {},
      fixture: FinishSubscriptionDaemonStart["fixture"] = {},
    ) {
      await Promise.race([loaded.promise, exited]);
      child.send({ start: { settings, fixture } satisfies FinishSubscriptionDaemonStart });
      return { child, prompt, ...(await Promise.race([ready.promise, exited])) };
    },
  };
}
async function restartFixture(root: string) {
  const fixture = forkFixture(root);
  try {
    return await fixture.start();
  } catch (error) {
    await stopFixture(fixture.child, true);
    throw error;
  }
}

type Fixture = ReturnType<typeof forkFixture>;
async function stopFixture(child: ChildProcess, abrupt: boolean) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  if (abrupt) child.kill("SIGKILL");
  else child.send("stop");
  await exited;
}
async function readPrompts(root: string): Promise<string[]> {
  try {
    return (await readFile(path.join(root, "parent-prompts.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

// Each test below restarts the daemon into up to three processes, forked and loaded before it
// starts. Loading the daemon from source takes 20-30 s on a busy machine; paid at each restart
// inside a test, it used up the test's time before the restarted daemon had resumed anything.
let fixtureRoot: string;
let fixtures: [Fixture, Fixture, Fixture];
beforeEach(async () => {
  fixtureRoot = await mkdtemp(path.join(tmpdir(), "daemon-restart-process-"));
  fixtures = [forkFixture(fixtureRoot), forkFixture(fixtureRoot), forkFixture(fixtureRoot)];
  await Promise.all(fixtures.map((fixture) => fixture.loaded));
});
afterEach(async () => {
  for (const fixture of fixtures.toReversed()) await stopFixture(fixture.child, true);
  await rm(fixtureRoot, { recursive: true, force: true });
});

test.each([false, true])(
  "durable finish subscriptions recover a running child after restart (abrupt=%s)",
  async (abrupt) => {
    let client: DaemonClient | undefined;
    let mcp: Client | undefined;
    try {
      const first = await fixtures[0].start({ resumeOnStartup: true });
      client = new DaemonClient({ url: `ws://127.0.0.1:${first.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      await client.fetchAgents({ subscribe: {} });
      const parent = await client.createAgent({
        provider: "claude",
        cwd: first.cwd,
        title: "Durable parent",
        modeId: "full-access",
      });
      mcp = new Client({ name: "durable-parent", version: "1" });
      await mcp.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${first.port}/_internal/mcp/agents?callerAgentId=${parent.id}`),
          {
            requestInit: ownerRequest(first.ownerEndpoint!),
          },
        ),
      );
      const result = await mcp.callTool({
        name: "create_agent",
        arguments: {
          provider: "claude/claude-test",
          title: "Held child",
          initialPrompt: "HOLD_CHILD",
        },
      });
      expect(result.isError).not.toBe(true);
      const childId = (result.structuredContent as { agentId: string }).agentId;
      expect((await client.fetchAgent(childId))?.agent.status).toBe("running");
      // Kill only after the running snapshot commits, so this exercises bootstrap repair
      // rather than recovery of the earlier idle snapshot while its write is pending.
      await expect
        .poll(
          async () =>
            (
              await new AgentStorage(path.join(first.paseoHome, "agents"), createTestLogger()).get(
                childId,
              )
            )?.lastStatus,
        )
        .toBe("running");
      expect(await readSavedSubscriptions(first.paseoHome)).toHaveLength(1);
      await mcp.close();
      mcp = undefined;
      await client.close();
      client = undefined;
      await stopFixture(first.child, abrupt);
      const second = await fixtures[1].start({ resumeOnStartup: true });
      await second.prompt((prompt) => prompt.includes('kind="agent-notification"'));
      const prompts = await readPrompts(fixtureRoot);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(`Agent ${childId}`);
      expect(prompts[0]).not.toContain("was closed");
      const recoveredPrompts = (await readFile(path.join(fixtureRoot, "all-prompts.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(recoveredPrompts.filter((entry) => entry.prompt === "Resume working.")).toHaveLength(
        1,
      );
      const restored = recoveredPrompts.find((entry) => entry.prompt === "Resume working.").config;
      const original = recoveredPrompts.find((entry) =>
        String(entry.prompt).includes("HOLD_CHILD"),
      ).config;
      expect(restored).toMatchObject({
        provider: original.provider,
        model: original.model,
        modeId: original.modeId,
        cwd: original.cwd,
      });

      // Subscription remains durable in SQLite with lastNotifiedTurnId recorded.
      await expect
        .poll(async () => (await readSavedSubscriptions(second.paseoHome))[0]?.lastNotifiedTurnId, {
          timeout: 5000,
        })
        .toBeTruthy();
      client = new DaemonClient({ url: `ws://127.0.0.1:${second.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      await client.fetchAgents({ subscribe: {} });
      expect((await client.fetchAgent(childId))?.agent.status).toBe("idle");
      await client.close();
      client = undefined;
      await stopFixture(second.child, false);
      const third = await fixtures[2].start({ resumeOnStartup: true });
      // Third restart must not replay the already-notified turn.
      expect(await readPrompts(fixtureRoot)).toHaveLength(1);
      expect(await readSavedSubscriptions(third.paseoHome)).toHaveLength(1);
    } catch (error) {
      console.error(
        await readFile(path.join(fixtureRoot, "fixture.log"), "utf8").catch(() => "No fixture log"),
      );
      throw error;
    } finally {
      await mcp?.close();
      await client?.close();
    }
  },
  60000,
);

test.each([undefined, false, true])(
  "host restart recovery settings (enabled=%s)",
  async (enabled) => {
    let client: DaemonClient | undefined;
    const settings = { resumeOnStartup: enabled, resumePrompt: "Continue exactly.\n" };
    try {
      const first = await fixtures[0].start(settings);
      client = new DaemonClient({ url: `ws://127.0.0.1:${first.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      const working = await client.createAgent({
        provider: "claude",
        cwd: first.cwd,
        modeId: "full-access",
      });
      const idle = await client.createAgent({
        provider: "claude",
        cwd: first.cwd,
        modeId: "full-access",
      });
      await client.sendMessage(working.id, "HOLD_CHILD");
      await expect
        .poll(
          async () =>
            (
              await new AgentStorage(path.join(first.paseoHome, "agents"), createTestLogger()).get(
                working.id,
              )
            )?.lastStatus,
        )
        .toBe("running");
      const original = await new AgentStorage(
        path.join(first.paseoHome, "agents"),
        createTestLogger(),
      ).get(working.id);
      await client.close();
      client = undefined;
      await stopFixture(first.child, false);
      const second = await fixtures[1].start(settings);
      client = new DaemonClient({ url: `ws://127.0.0.1:${second.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      // Resume runs in the background; it is done once the saved intent is consumed.
      // Construct a fresh AgentStorage per poll so the in-memory cache does not hide disk updates.
      await expect
        .poll(
          async () =>
            (
              await new AgentStorage(path.join(second.paseoHome, "agents"), createTestLogger()).get(
                working.id,
              )
            )?.resumeOnStartup,
          { timeout: 10000 },
        )
        .toBe(false);
      const storage = new AgentStorage(path.join(second.paseoHome, "agents"), createTestLogger());
      const resumePrompts = async () =>
        (await readFile(path.join(fixtureRoot, "all-prompts.jsonl"), "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.prompt === settings.resumePrompt);
      // The intent is consumed before the provider has opened, which can take seconds.
      await expect.poll(resumePrompts, { timeout: 10_000 }).toHaveLength(enabled ? 1 : 0);
      expect((await client.fetchAgent(idle.id))?.agent.status).toBe("closed");
      const restored = await storage.get(working.id);
      expect(restored?.persistence?.sessionId).toBe(original?.persistence?.sessionId);
    } finally {
      await client?.close();
    }
  },
  60000,
);

test("a provider that is slow to reopen does not hold daemon startup", async () => {
  let client: DaemonClient | undefined;
  try {
    const first = await fixtures[0].start({ resumeOnStartup: true });
    client = new DaemonClient({ url: `ws://127.0.0.1:${first.port}/ws`, appVersion: "0.13.0" });
    await client.connect();
    const working = await client.createAgent({
      provider: "claude",
      cwd: first.cwd,
      modeId: "full-access",
    });
    await client.sendMessage(working.id, "HOLD_CHILD");
    await expect
      .poll(
        async () =>
          (
            await new AgentStorage(path.join(first.paseoHome, "agents"), createTestLogger()).get(
              working.id,
            )
          )?.lastStatus,
      )
      .toBe("running");
    await client.close();
    client = undefined;
    await stopFixture(first.child, false);

    const second = await fixtures[1].start({ resumeOnStartup: true }, { holdResume: true });
    client = new DaemonClient({ url: `ws://127.0.0.1:${second.port}/ws`, appVersion: "0.13.0" });
    await client.connect();
    expect((await client.fetchAgent(working.id))?.agent.id).toBe(working.id);
    second.child.send("release-resume");
    await second.prompt((prompt) => prompt === "Resume working.");
    expect(
      (await readFile(path.join(fixtureRoot, "all-prompts.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).prompt)
        .filter((prompt) => prompt === "Resume working."),
    ).toHaveLength(1);
  } finally {
    await client?.close();
  }
}, 30000);

/** Real daemon processes: state reaches disk asynchronously. */
const SETTLE = { timeout: 15000 };
async function connectClient(port: number): Promise<DaemonClient> {
  const client = new DaemonClient({ url: `ws://127.0.0.1:${port}/ws`, appVersion: "0.13.0" });
  await client.connect();
  await client.fetchAgents({ subscribe: {} });
  return client;
}
async function readSavedSubscriptions(paseoHome: string) {
  const dbPath = path.join(paseoHome, "paseo.db");
  if (!existsSync(dbPath)) return [];
  const database = openDaemonDatabase({
    path: dbPath,
    modules: [agentSubscriptionsSchema],
    logger: createTestLogger(),
  });
  try {
    return await createSqliteAgentSubscriptionStore(database).list();
  } finally {
    database.close();
  }
}
async function readSavedQueue(
  paseoHome: string,
  agentId: string,
): Promise<Array<{ text: string; held: boolean; attachments: unknown[] }>> {
  const dbPath = path.join(paseoHome, "paseo.db");
  if (!existsSync(dbPath)) return [];
  const database = openDaemonDatabase({
    path: dbPath,
    modules: [agentMessageQueueSchema],
    logger: createTestLogger(),
  });
  try {
    return await createSqliteAgentMessageQueueStore(database).listByRecipient(agentId);
  } finally {
    database.close();
  }
}
async function readAllPrompts(root: string): Promise<string[]> {
  return (await readFile(path.join(root, "all-prompts.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.stringify(JSON.parse(line).prompt));
}
async function promptsContaining(root: string, text: string): Promise<string[]> {
  return (await readAllPrompts(root)).filter((prompt) => prompt.includes(text));
}
/** An agent whose turn stays open until the daemon process goes away. */
async function createBusyAgent(client: DaemonClient, paseoHome: string, cwd: string) {
  const agent = await client.createAgent({ provider: "claude", cwd, modeId: "full-access" });
  await client.sendMessage(agent.id, "HOLD_CHILD");
  await expect
    .poll(
      async () =>
        (await new AgentStorage(path.join(paseoHome, "agents"), createTestLogger()).get(agent.id))
          ?.lastStatus,
      SETTLE,
    )
    .toBe("running");
  return agent.id;
}
async function withDaemons(
  run: (daemons: {
    root: string;
    start(): ReturnType<typeof restartFixture>;
    connect(port: number): Promise<DaemonClient>;
  }) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "durable-queue-process-"));
  const processes: ChildProcess[] = [];
  const clients: DaemonClient[] = [];
  try {
    await run({
      root,
      async start() {
        const fixture = await restartFixture(root);
        processes.push(fixture.child);
        return fixture;
      },
      async connect(port) {
        const client = await connectClient(port);
        clients.push(client);
        return client;
      },
    });
  } catch (error) {
    console.error(
      await readFile(path.join(root, "fixture.log"), "utf8").catch(() => "No fixture log"),
    );
    throw error;
  } finally {
    for (const client of clients) await client.close();
    for (const child of processes.toReversed()) await stopFixture(child, true);
    await rm(root, { recursive: true, force: true });
  }
}

test.each([false, true])(
  "a queued agent message survives a restart and runs before its finish notice (abrupt=%s)",
  async (abrupt) => {
    await withDaemons(async ({ root, start, connect }) => {
      const first = await start();
      const client = await connect(first.port);
      const parent = await client.createAgent({
        provider: "claude",
        cwd: first.cwd,
        modeId: "full-access",
      });
      const childId = await createBusyAgent(client, first.paseoHome, first.cwd);
      const mcp = new Client({ name: "queue-parent", version: "1" });
      await mcp.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${first.port}/_internal/mcp/agents?callerAgentId=${parent.id}`),
          {
            requestInit: ownerRequest(first.ownerEndpoint!),
          },
        ),
      );
      await mcp.callTool({
        name: "subscribe_agent",
        arguments: { agentId: childId },
      });
      const sent = await mcp.callTool({
        name: "send_agent_prompt",
        arguments: { agentId: childId, prompt: "QUEUED_FOLLOW_UP" },
      });
      expect(sent.structuredContent).toMatchObject({ deliveryStatus: "queued", subscribed: true });
      expect(await readSavedQueue(first.paseoHome, childId)).toMatchObject([
        { text: "QUEUED_FOLLOW_UP", held: false },
      ]);
      await mcp.close();
      await client.close();
      await stopFixture(first.child, abrupt);

      await start();
      await expect.poll(() => readPrompts(root), SETTLE).toHaveLength(1);

      const prompts = await readAllPrompts(root);
      const followUp = prompts.findIndex(
        (prompt) => prompt.includes("QUEUED_FOLLOW_UP") && !prompt.includes("agent-notification"),
      );
      const notice = prompts.findIndex((prompt) => prompt.includes("agent-notification"));
      expect(followUp).toBeGreaterThanOrEqual(0);
      expect(notice).toBeGreaterThan(followUp);
      expect(prompts[notice]).toContain("finished.");
      expect(prompts[notice]).not.toContain("was closed");
    });
  },
  60000,
);

test("Stop holds the queue and its finish notice across a restart until the next prompt", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start();
    const client = await connect(first.port);
    const parent = await client.createAgent({
      provider: "claude",
      cwd: first.cwd,
      modeId: "full-access",
    });
    const agentId = await createBusyAgent(client, first.paseoHome, first.cwd);
    const mcp = new Client({ name: "held-parent", version: "1" });
    await mcp.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${first.port}/_internal/mcp/agents?callerAgentId=${parent.id}`),
        {
          requestInit: ownerRequest(first.ownerEndpoint!),
        },
      ),
    );
    await mcp.callTool({
      name: "send_agent_prompt",
      arguments: { agentId, prompt: "HELD_NOTE respond with exactly: HELD_DONE" },
    });
    await client.cancelAgent(agentId);
    await expect
      .poll(() => readSavedQueue(first.paseoHome, agentId), SETTLE)
      .toMatchObject([{ text: "HELD_NOTE respond with exactly: HELD_DONE", held: true }]);
    await mcp.callTool({
      name: "subscribe_agent",
      arguments: { agentId },
    });
    await mcp.close();
    await client.close();
    await stopFixture(first.child, false);

    const second = await start();
    const restarted = await connect(second.port);
    expect(await readSavedQueue(second.paseoHome, agentId)).toMatchObject([{ held: true }]);
    await restarted.sendMessage(agentId, "NEXT_PROMPT respond with exactly: FOLLOW_UP_DONE");

    // The held message stays held across restart, drains after the next prompt reopens the queue,
    // and the durable subscription notifies once settled.
    await expect.poll(() => readSavedQueue(second.paseoHome, agentId), SETTLE).toEqual([]);
    await expect
      .poll(async () => (await readPrompts(root)).join("\n"), SETTLE)
      .toContain("HELD_DONE");
    const prompts = await readAllPrompts(root);
    const nextIdx = prompts.findIndex((prompt) => prompt.includes("NEXT_PROMPT"));
    const heldIdx = prompts.findIndex((prompt) => prompt.includes("HELD_NOTE"));
    expect(nextIdx).toBeGreaterThanOrEqual(0);
    expect(heldIdx).toBeGreaterThan(nextIdx);
  });
}, 60000);

test("archive and delete drop a recipient's queue, and shutdown keeps it", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start();
    const client = await connect(first.port);
    const archived = await createBusyAgent(client, first.paseoHome, first.cwd);
    const deleted = await createBusyAgent(client, first.paseoHome, first.cwd);
    const kept = await createBusyAgent(client, first.paseoHome, first.cwd);
    for (const agentId of [archived, deleted, kept])
      await client.sendMessage(agentId, `NOTE_FOR_${agentId}`, { activeTurnBehavior: "queue" });

    await client.archiveAgent(archived);
    await client.deleteAgent(deleted);

    await expect.poll(() => readSavedQueue(first.paseoHome, archived), SETTLE).toEqual([]);
    await expect.poll(() => readSavedQueue(first.paseoHome, deleted), SETTLE).toEqual([]);
    await client.close();
    await stopFixture(first.child, false);
    expect(await readSavedQueue(first.paseoHome, kept)).toMatchObject([
      { text: `NOTE_FOR_${kept}`, held: false },
    ]);
    expect(await promptsContaining(root, `NOTE_FOR_${archived}`)).toEqual([]);
    expect(await promptsContaining(root, `NOTE_FOR_${deleted}`)).toEqual([]);
    expect(await promptsContaining(root, `NOTE_FOR_${kept}`)).toEqual([]);
  });
}, 60000);

test("a retried queued message is delivered once across a restart, with its image in uploads", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start();
    const client = await connect(first.port);
    const agentId = await createBusyAgent(client, first.paseoHome, first.cwd);
    const imageData = Buffer.from("queued image bytes").toString("base64");
    const options = {
      messageId: "retried-message",
      activeTurnBehavior: "queue" as const,
      images: [{ data: imageData, mimeType: "image/png" }],
    };
    await client.sendMessage(agentId, "RETRIED_NOTE", options);
    await client.sendMessage(agentId, "RETRIED_NOTE", options);

    const saved = await readSavedQueue(first.paseoHome, agentId);
    expect(saved).toMatchObject([
      { text: "RETRIED_NOTE", attachments: [{ type: "uploaded_file", role: "image" }] },
    ]);
    expect(JSON.stringify(saved)).not.toContain(imageData);
    await client.close();
    await stopFixture(first.child, true);

    const second = await start();
    await expect.poll(() => promptsContaining(root, "RETRIED_NOTE"), SETTLE).toHaveLength(1);
    await expect.poll(() => readSavedQueue(second.paseoHome, agentId), SETTLE).toEqual([]);
    const restarted = await connect(second.port);
    await restarted.sendMessage(agentId, "RETRIED_NOTE", options);
    await restarted.sendMessage(agentId, "AFTER_RETRY", { activeTurnBehavior: "queue" });

    await expect.poll(() => promptsContaining(root, "AFTER_RETRY"), SETTLE).toHaveLength(1);
    const delivered = await promptsContaining(root, "RETRIED_NOTE");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain(imageData);
  });
}, 60000);

test("a message the saved timeline holds is not sent again after a crash mid-dispatch", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start();
    const client = await connect(first.port);
    const agent = await client.createAgent({
      provider: "claude",
      cwd: first.cwd,
      modeId: "full-access",
    });
    const text = "DELIVERED_ONCE respond with exactly: OK";
    await client.sendMessage(agent.id, text, { messageId: "crashed-delivery" });
    expect((await client.waitForFinish(agent.id, 15000)).status).toBe("idle");
    await client.close();
    await stopFixture(first.child, false);
    // What a daemon leaves when it dies after the provider took a queued message.
    expect(existsSync(path.join(first.paseoHome, "agent-queues"))).toBe(false);
    const database = openDaemonDatabase({
      path: path.join(first.paseoHome, "paseo.db"),
      modules: [agentMessageQueueSchema],
      logger: createTestLogger(),
    });
    try {
      const store = createSqliteAgentMessageQueueStore(database);
      await store.enqueue({
        id: "crashed-delivery",
        recipientId: agent.id,
        enqueuedAt: new Date().toISOString(),
        text,
        attachments: [],
        source: null,
        unarchive: true,
        clearPendingPermissions: false,
        urgency: null,
        held: false,
      });
      await store.markDispatching(agent.id, ["crashed-delivery"], new Date().toISOString());
    } finally {
      database.close();
    }

    const second = await start();
    const restarted = await connect(second.port);

    await expect.poll(() => readSavedQueue(second.paseoHome, agent.id), SETTLE).toEqual([]);
    expect(await promptsContaining(root, "DELIVERED_ONCE")).toHaveLength(1);
    // Reading the saved timeline opened no provider session.
    expect((await restarted.fetchAgent(agent.id))?.agent.status).toBe("closed");
  });
}, 60000);

// A Claude agent's prompt cache reads expired once its last request is a window old. A turn can
// sit that long in one tool call, a permission or a compaction, and a 5m window also runs out
// while the daemon restarts. The restart interrupted that turn, so it resumes all the same.
test.each([
  { state: "in a long tool call", prompt: "HOLD_CHILD", modeId: "full-access" },
  { state: "waiting on a permission", prompt: "rm -f permission.txt", modeId: "default" },
  { state: "inside an auto-compaction", prompt: "HOLD_COMPACTING", modeId: "full-access" },
])(
  "an agent stopped $state resumes once even when its prompt cache reads expired",
  async ({ prompt, modeId }) => {
    let client: DaemonClient | undefined;
    const settings = { resumeOnStartup: true, resumePrompt: "Continue exactly." };
    const readStartedPrompts = async () =>
      (await readFile(path.join(fixtureRoot, "all-prompts.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => String(JSON.parse(line).prompt));
    try {
      const first = await fixtures[0].start(settings);
      client = new DaemonClient({ url: `ws://127.0.0.1:${first.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      const agent = await client.createAgent({
        provider: "claude",
        model: "sonnet",
        cwd: first.cwd,
        modeId,
      });
      await client.sendMessage(agent.id, "ANSWERED_BEFORE");
      expect((await client.waitForFinish(agent.id, 10_000)).status).toBe("idle");
      await client.sendMessage(agent.id, prompt);
      const storage = () =>
        new AgentStorage(path.join(first.paseoHome, "agents"), createTestLogger());
      await expect.poll(async () => (await storage().get(agent.id))?.lastStatus).toBe("running");
      await client.close();
      client = undefined;
      await stopFixture(first.child, false);

      // The turn's last request is two hours old, past the 1h window a new Claude agent gets.
      const stopped = storage();
      const record = await stopped.get(agent.id);
      expect(record?.resumeOnStartup).toBe(true);
      const at = new Date(Date.now() - 2 * 60 * 60_000).toISOString();
      const sample = {
        at,
        turnId: null,
        isWarmPing: false,
        readTokens: 90_000,
        writeTokens: 1_000,
        uncachedTokens: 10,
      };
      await stopped.upsert({
        ...record!,
        promptCache: { lastRequest: sample, turnFirstRequest: sample },
      });
      await stopped.flush();

      const second = await fixtures[1].start(settings);
      await second.prompt((started) => started === settings.resumePrompt);
      client = new DaemonClient({ url: `ws://127.0.0.1:${second.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      await client.fetchAgents({ subscribe: {} });
      expect((await client.waitForFinish(agent.id, 10_000)).status).toBe("idle");
      // One resume turn, and neither the interrupted prompt nor the answered one is sent again.
      expect(await readStartedPrompts()).toEqual([
        "ANSWERED_BEFORE",
        prompt,
        settings.resumePrompt,
      ]);
    } catch (error) {
      console.error(
        await readFile(path.join(fixtureRoot, "fixture.log"), "utf8").catch(() => "No fixture log"),
      );
      throw error;
    } finally {
      await client?.close();
    }
  },
  60000,
);
