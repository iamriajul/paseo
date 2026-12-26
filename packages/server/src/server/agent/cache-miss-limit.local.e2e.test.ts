// The cache miss limit against the Claude Code the daemon would launch, talking to a local stub of
// the Messages API: no model, gateway or account. A fake session cannot show whether Claude Code
// compacts right after its turn was interrupted by the request that missed.
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { CacheMissLimit } from "./cache-miss-limit.js";
import { ClaudeAgentClient } from "./providers/claude/agent.js";

/** Answers each request over SSE; `cold` makes it write its whole context instead of reading it. */
async function startMessagesStub() {
  const prompts: string[] = [];
  const state = { cold: false };
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    if (!request.url?.startsWith("/v1/messages") || request.url.includes("count_tokens")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ input_tokens: 1 }));
      return;
    }
    const { messages } = JSON.parse(body) as { messages: unknown[] };
    prompts.push(JSON.stringify(messages.at(-1)));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (data: { type: string; [key: string]: unknown }) => {
      response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    emit({
      type: "message_start",
      message: {
        id: `msg_${prompts.length}`,
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 10,
          output_tokens: 0,
          cache_creation_input_tokens: state.cold ? 40_005 : 5,
          cache_read_input_tokens: state.cold ? 0 : 40_000,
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
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The stub has no TCP address");
  return { prompts, state, baseUrl: `http://127.0.0.1:${address.port}` };
}

test("compacts right after the interrupted miss, then closes Claude Code", async () => {
  const cwd = await createTempDir("cache-miss-limit-claude-", { cleanup: "manual" });
  onTestFinished(() => removeTempDir(cwd));
  const configDir = path.join(cwd, "config");
  await mkdir(configDir);
  await writeFile(path.join(configDir, "settings.json"), "{}");
  const stub = await startMessagesStub();
  const logger = createTestLogger();
  const storage = new AgentStorage(path.join(cwd, "agents"), logger);
  const manager = new AgentManager({
    clients: {
      claude: new ClaudeAgentClient({
        logger,
        runtimeSettings: {
          env: {
            ANTHROPIC_BASE_URL: stub.baseUrl,
            ANTHROPIC_AUTH_TOKEN: "fixture-token",
            ANTHROPIC_API_KEY: "",
            CLAUDE_CONFIG_DIR: configDir,
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          },
        },
      }),
    },
    registry: storage,
    logger,
  });
  const limit = new CacheMissLimit({
    agentManager: manager,
    agentStorage: storage,
    limit: () => 2,
    logger,
  });
  manager.setCacheMissLimit(limit);
  const agent = await manager.createAgent(
    {
      provider: "claude",
      cwd,
      model: "claude-haiku-5-5",
      modeId: "bypassPermissions",
      providerOptions: { prompt_cache_ttl: "1h" },
    },
    undefined,
    { workspaceId: undefined },
  );
  const events: AgentStreamEvent[] = [];
  manager.subscribe((event) => {
    if (event.type === "agent_stream") events.push(event.event);
  });
  await manager.runAgent(agent.id, "start");
  stub.state.cold = true;
  await manager.runAgent(agent.id, "question 1");
  await manager.runAgent(agent.id, "question 2");
  await manager.runAgent(agent.id, "question 3").catch(() => undefined);

  await vi.waitFor(() => expect(manager.getAgent(agent.id)).toBeNull(), { timeout: 40_000 });
  await limit.settled(agent.id);
  await manager.flush();
  const record = await storage.get(agent.id);
  expect(record?.promptCache?.missBlock).toMatchObject({ misses: 3, limit: 2, compacted: true });
  expect(stub.prompts.at(-1)).toContain("summary");
  expect(events.filter((event) => event.type === "turn_failed")).toEqual([]);
}, 90_000);
