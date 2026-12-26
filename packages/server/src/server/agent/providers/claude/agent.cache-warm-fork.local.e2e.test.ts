import { createTempDir, removeTempDir } from "../../../../test-utils/temp-dir.js";
// The v2 warm-up contract: six Claude Code behaviours the fork warm-up (`warmPromptCache`)
// relies on, each measured on a single Claude Code version. This suite runs the Claude Code the
// daemon would launch against a local stub of the Messages API, so a Claude Code upgrade that
// breaks one fails here before release (docs/release.md, "Claude Code contract").
//
// 1. The fork's request names the session it forks: `ANTHROPIC_CUSTOM_HEADERS` replaces Claude
//    Code's own `X-Claude-Code-Session-Id`, so a gateway with session affinity sends it to the
//    account that holds the session's cache (checked on 2.1.316).
// 2. The fork keeps the cache key and resends no instruction file that changed during the
//    session, with `CLAUDE_CODE_DISABLE_CLAUDE_MDS` (checked on 2.1.318).
// 3. The fork leaves the session as it was: the agent's next request carries none of the fork's
//    turn, so warm-ups leave nothing in the transcript (`persistSession: false`).
// 4. The fork sends the tools of an MCP server that loads eagerly, though it starts no servers:
//    they come from the prompt Claude Code recorded (checked on 2.1.358). A session launched
//    without that record is not forked.
// 5. A compaction drops the record, and the next launch that may record renders the prompt again
//    (checked on 2.1.358). That is when a session without the record gets one.
// 6. The fork of a session that is about to compact reads the context and compacts nothing, with
//    `DISABLE_AUTO_COMPACT` (checked on 2.1.358).
import { execFileSync } from "node:child_process";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { DEFAULT_CACHE_WARM_PING_PROMPT } from "@getpaseo/protocol/agent-cache-warm";
import { afterAll, describe, expect, test } from "vitest";
import type { AgentSession } from "../../agent-sdk-types.js";
import { collectSessionTurnEvents } from "../test-utils/session-stream-adapter.js";
import { ClaudeAgentClient } from "./agent.js";

interface CapturedRequest {
  messages: Array<{ role: string; content: unknown }>;
  system: unknown;
  tools: unknown;
  headers: IncomingHttpHeaders;
}

function requestText(request: CapturedRequest): string {
  return JSON.stringify(request.messages);
}

/**
 * The history with cache breakpoints removed. Claude Code moves `cache_control` to the newest
 * blocks on every request, and a breakpoint is not part of the cached prefix; string and
 * one-text-block content are the same tokens.
 */
function withoutBreakpoints(messages: CapturedRequest["messages"]): unknown {
  return JSON.parse(
    JSON.stringify(messages, (key, value: unknown) =>
      key === "cache_control" ? undefined : value,
    ),
    (_key, value: unknown) =>
      Array.isArray(value) &&
      value.length === 1 &&
      value[0]?.type === "text" &&
      Object.keys(value[0]).length === 2
        ? value[0].text
        : value,
  );
}

interface Stub {
  requests: CapturedRequest[];
  /** What the API says the next requests read from the cache, which is how full the context is. */
  cachedTokens: number;
  baseUrl: string;
  close(): Promise<void>;
}

/** A Messages API that answers every request "ok" with a cache read, and records it. */
async function startMessagesStub(): Promise<Stub> {
  const requests: CapturedRequest[] = [];
  const usage = { cachedTokens: 1_000 };
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (!request.url?.startsWith("/v1/messages") || request.url.includes("count_tokens")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ input_tokens: 1 }));
      return;
    }
    const parsed = JSON.parse(body) as Omit<CapturedRequest, "headers">;
    requests.push({ ...parsed, headers: request.headers });
    response.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (data: { type: string; [key: string]: unknown }) => {
      response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    emit({
      type: "message_start",
      message: {
        id: `msg_fork_${requests.length}`,
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 10,
          output_tokens: 0,
          cache_creation_input_tokens: 5,
          cache_read_input_tokens: usage.cachedTokens,
        },
      },
    });
    emit({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    emit({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } });
    emit({ type: "content_block_stop", index: 0 });
    emit({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    });
    emit({ type: "message_stop" });
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture has no TCP address");
  return {
    requests,
    get cachedTokens() {
      return usage.cachedTokens;
    },
    set cachedTokens(tokens) {
      usage.cachedTokens = tokens;
    },
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const MCP_SERVER_SOURCE = `
import { createInterface } from "node:readline";
const tool = { name: "lookup", description: "Look up", inputSchema: { type: "object" } };
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const results = {
    initialize: {
      protocolVersion: params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "eager", version: "1" },
    },
    "tools/list": { tools: [tool] },
  };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: results[method] ?? {} }) + "\\n");
});
`;

interface Fixture {
  cwd: string;
  claudeMd: string;
  stub: Stub;
  client: ClaudeAgentClient;
  session: AgentSession;
  close(): Promise<void>;
}

async function startSession(systemPrompt?: string): Promise<Fixture> {
  const cwd = await createTempDir(".claude-cache-warm-fork-", { cleanup: "manual" });
  const configDir = path.join(cwd, "config");
  await mkdir(configDir);
  await writeFile(path.join(configDir, "settings.json"), "{}");
  const claudeMd = path.join(cwd, "CLAUDE.md");
  await writeFile(claudeMd, "# Project\n\n- the first rule\n");
  const mcpServer = path.join(cwd, "mcp-server.mjs");
  await writeFile(mcpServer, MCP_SERVER_SOURCE);
  const stub = await startMessagesStub();
  const client = new ClaudeAgentClient({
    logger: pino({ level: "silent" }),
    runtimeSettings: {
      env: {
        ANTHROPIC_BASE_URL: stub.baseUrl,
        ANTHROPIC_AUTH_TOKEN: "fixture-token",
        ANTHROPIC_API_KEY: "",
        CLAUDE_CONFIG_DIR: configDir,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        // The machine's own values would move the size at which Claude Code compacts by itself.
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000",
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: "200000",
      },
    },
  });
  const session = await client.createSession({
    provider: "claude",
    cwd,
    model: "claude-haiku-5-5",
    featureValues: { prompt_cache_ttl: "5m" },
    ...(systemPrompt ? { systemPrompt } : {}),
    mcpServers: {
      eager: { type: "stdio", command: process.execPath, args: [mcpServer], alwaysLoad: true },
    },
  });
  const started: Fixture = {
    cwd,
    claudeMd,
    stub,
    client,
    session,
    async close() {
      try {
        await started.session.close();
      } finally {
        try {
          await stub.close();
        } finally {
          await removeTempDir(cwd);
        }
      }
    },
  };
  return started;
}

async function runTurn(fixture: Fixture, prompt: string): Promise<CapturedRequest> {
  await collectSessionTurnEvents(fixture.session, prompt, { signal: AbortSignal.timeout(30_000) });
  return fixture.stub.requests.at(-1)!;
}

async function warm(fixture: Fixture): Promise<CapturedRequest> {
  const before = fixture.stub.requests.length;
  await expect(fixture.session.warmPromptCache!()).resolves.toMatchObject({ readTokens: 1_000 });
  const fork = fixture.stub.requests.slice(before).at(-1);
  if (!fork) throw new Error("The warm-up fork sent no request");
  return fork;
}

/** The Claude Code this run checks, named in every test so a failure says which version broke. */
const CLAUDE_CODE_VERSION = execFileSync("claude", ["--version"], { encoding: "utf8" }).trim();

let fixtures: Fixture[] = [];
afterAll(async () => {
  await Promise.allSettled(fixtures.map((fixture) => fixture.close()));
  fixtures = [];
});

async function openFixture(systemPrompt?: string): Promise<Fixture> {
  const started = await startSession(systemPrompt);
  fixtures.push(started);
  return started;
}

describe(`v2 warm-up contract on Claude Code ${CLAUDE_CODE_VERSION}`, () => {
  test("contract 1: the warm-up fork names the session it forks in X-Claude-Code-Session-Id", async () => {
    const current = await openFixture();
    const agentRequest = await runTurn(current, "say ok");
    const sessionId = current.session.id;
    expect(sessionId).toBeTruthy();
    expect(agentRequest.headers["x-claude-code-session-id"]).toBe(sessionId);

    const fork = await warm(current);
    // One header, the session's: Claude Code would otherwise send the fork's own new session id.
    expect(fork.headers["x-claude-code-session-id"]).toBe(sessionId);
  }, 90_000);

  // A warm-up fork is a fresh Claude Code process resuming the session. On start it re-reads the
  // instruction files (CLAUDE.md, auto-memory) and appends every one that changed since the
  // session's copy, in full, to its prompt. The agent's own process sends nothing of the kind, so
  // those tokens are written to the cache on every warm-up and never read again.
  test("contract 2: a warm-up fork keeps the cache key and does not resend changed instruction files", async () => {
    const current = await openFixture();
    const agentRequest = await runTurn(current, "say ok");
    expect(requestText(agentRequest)).toContain("the first rule");

    await appendFile(current.claudeMd, "- a rule added while the agent ran\n");
    const fork = await warm(current);

    // The fork keeps the cache key: same system prompt, tools and history as the agent's request.
    expect(fork.system).toEqual(agentRequest.system);
    expect(fork.tools).toEqual(agentRequest.tools);
    expect(fork.messages[0]).toEqual(agentRequest.messages[0]);
    // And sends no fresh copy of the changed instruction file.
    expect(requestText(fork)).not.toContain("a rule added while the agent ran");
    expect(requestText(fork)).not.toContain("these differ from their earlier copies");
  }, 90_000);

  test("contract 3: a warm-up fork leaves nothing in the session the agent resumes", async () => {
    const current = await openFixture();
    const first = await runTurn(current, "say ok");
    const fork = await warm(current);
    const ping = DEFAULT_CACHE_WARM_PING_PROMPT.slice(0, 20);
    expect(requestText(fork)).toContain(ping);

    // A relaunch reads the session back from its transcript, where a fork that wrote to it shows.
    const handle = current.session.describePersistence();
    if (!handle) throw new Error("The session has no persistence handle");
    await current.session.close();
    current.session = await current.client.resumeSession(handle);
    const next = await runTurn(current, "say ok again");
    expect(requestText(next)).not.toContain(ping);
    // The session's history carries on from its own last request.
    expect(withoutBreakpoints(next.messages.slice(0, first.messages.length))).toEqual(
      withoutBreakpoints(first.messages),
    );
  }, 90_000);

  test("contract 4: a warm-up fork sends the eager MCP tools, and is not sent where it could not", async () => {
    const current = await openFixture();
    const agentRequest = await runTurn(current, "say ok");
    expect(JSON.stringify(agentRequest.tools)).toContain("mcp__eager__lookup");
    expect((await warm(current)).tools).toEqual(agentRequest.tools);

    // A session stored before Paseo kept a receipt for the recorded prompt runs without the record.
    const handle = current.session.describePersistence();
    if (!handle) throw new Error("The session has no persistence handle");
    await current.session.close();
    const { claudePromptSnapshot: _receipt, ...metadata } = handle.metadata ?? {};
    current.session = await current.client.resumeSession({ ...handle, metadata });
    await runTurn(current, "say ok again");
    const sent = current.stub.requests.length;
    expect(current.session.canWarmPromptCache!()).toBe(false);
    await expect(current.session.warmPromptCache!()).resolves.toBeNull();
    expect(current.stub.requests).toHaveLength(sent);
  }, 90_000);

  test("contract 5: a compaction drops the recorded prompt, so a session without it records again", async () => {
    const current = await openFixture("The first append");
    await runTurn(current, "say ok");
    const reopenWith = async (systemPrompt: string) => {
      const handle = current.session.describePersistence();
      if (!handle) throw new Error("The session has no persistence handle");
      await current.session.close();
      current.session = await current.client.resumeSession(handle, { systemPrompt });
    };
    await reopenWith("The second append");
    await runTurn(current, "say ok again");
    expect(current.session.canWarmPromptCache!()).toBe(false);
    await collectSessionTurnEvents(current.session, "/compact", {
      signal: AbortSignal.timeout(30_000),
    });
    const compacted = await runTurn(current, "say ok after the compaction");

    await reopenWith("The second append");
    const reopened = await runTurn(current, "say ok after the reopen");
    // The agent's own cache survives the reopen, and the old record is not used.
    expect(reopened.system).toEqual(compacted.system);
    expect(reopened.tools).toEqual(compacted.tools);
    expect(JSON.stringify(reopened.system)).toContain("The second append");
    const fork = await warm(current);
    expect(fork.system).toEqual(reopened.system);
    expect(fork.tools).toEqual(reopened.tools);
  }, 90_000);

  test("contract 6: a warm-up fork of a nearly full context reads it and does not compact", async () => {
    const current = await openFixture();
    // Claude Code compacts only a conversation of a few turns.
    await runTurn(current, "say ok");
    await runTurn(current, "say ok again");
    current.stub.cachedTokens = 190_000;
    const agentRequest = await runTurn(current, "say ok once more");
    const before = current.stub.requests.length;

    await expect(current.session.warmPromptCache!()).resolves.toMatchObject({
      readTokens: 190_000,
    });
    const sent = current.stub.requests.slice(before);
    expect(sent).toHaveLength(1);
    const fork = sent[0]!;
    expect(fork.system).toEqual(agentRequest.system);
    expect(fork.tools).toEqual(agentRequest.tools);
    expect(withoutBreakpoints(fork.messages.slice(0, agentRequest.messages.length))).toEqual(
      withoutBreakpoints(agentRequest.messages),
    );
    // The agent itself is at the size where its next turn compacts.
    await runTurn(current, "say ok a last time");
    expect(current.stub.requests.length).toBeGreaterThan(before + 2);
  }, 90_000);
});
