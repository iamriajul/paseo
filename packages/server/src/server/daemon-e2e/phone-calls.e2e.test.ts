import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { PhoneCallRecord } from "@getpaseo/protocol/messages";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import type { PhoneCallsTimings } from "../phone-calls/index.js";
import { readClock } from "../phone-calls/rules.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { FakeLiveGateway, tone } from "../test-utils/fake-live-gateway.js";
import { ownerRequest } from "../test-utils/owner-request.js";

const HELPER = fileURLToPath(
  new URL("../phone-calls/test-utils/fake-whatsapp-helper.mjs", import.meta.url),
);
const TIMEOUT = { timeout: 15_000, interval: 20 };
/** The fake program picks up for this number. 2 declines, 3 does not answer, 4 is busy. */
const OWNER = "+15550111";
const BRIEF = {
  title: "Which database",
  background: "The prototype works on both. The release is tomorrow.",
  questions: [
    {
      question: "Postgres or SQLite?",
      options: [{ label: "Postgres" }, { label: "SQLite" }],
      recommendation: "Postgres, because two hosts write at once.",
    },
    { question: "Ship tomorrow?" },
  ],
};

interface HelperCommand {
  type: string;
  [key: string]: unknown;
}

let gateway: FakeLiveGateway;
let context: DaemonTestContext;
let homeRoot: string | null = null;
const clients: Client[] = [];

interface SetupOptions {
  ownerNumber?: string;
  timings?: Partial<PhoneCallsTimings>;
}

async function startDaemon(timings: Partial<PhoneCallsTimings> = {}): Promise<void> {
  homeRoot ??= await createTempDir("paseo-phone-calls-", { cleanup: "manual" });
  gateway = new FakeLiveGateway();
  context = await createDaemonTestContext({
    paseoHomeRoot: homeRoot,
    cleanup: false,
    agentGateway: { enabled: true, baseUrl: await gateway.listen(), apiKey: "test-key" },
    phoneCalls: {
      helperPath: HELPER,
      timings: { goodbyeMs: 300, betweenCallsMs: 0, ...timings },
    },
  });
}

async function stopDaemon(): Promise<void> {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await context.cleanup();
  await gateway.close();
}

afterEach(async () => {
  await stopDaemon();
  if (homeRoot) await removeTempDir(homeRoot);
  homeRoot = null;
});

function helperFile(name: string): string {
  return path.join(context.daemon.paseoHome, "phone-calls", "whatsapp", name);
}

/** Has the phone at the other end of the fake program do something. */
async function onPhone(action: "scan" | "hang-up" | "crash" | "log-out"): Promise<void> {
  await writeFile(helperFile(action), "");
}

async function helperCommands(type: string): Promise<HelperCommand[]> {
  const log = await readFile(helperFile("commands.log"), "utf8");
  return log
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as HelperCommand)
    .filter((command) => command.type === type);
}

async function countPlayedBytes(): Promise<number> {
  let played = 0;
  for (const { bytes } of await helperCommands("audio")) played += Number(bytes);
  return played;
}

async function createAgent(title: string): Promise<string> {
  const agent = await context.client.createAgent({
    provider: "codex",
    cwd: context.daemon.paseoHome,
    title,
  });
  return agent.id;
}

/** A linked number and one agent that may call. */
async function setUp({ ownerNumber = OWNER, timings }: SetupOptions = {}): Promise<string> {
  await startDaemon(timings);
  const agentId = await createAgent("Storage work");
  const { client } = context;
  await client.configurePhoneCalls({
    enabled: true,
    ownerNumber,
    allowedAgentIds: [agentId],
    quietHours: { enabled: false, start: "22:00", end: "08:00" },
  });
  await client.startPhoneCallsLink({ method: "qr" });
  await vi.waitFor(async () => {
    expect((await client.getPhoneCallsStatus()).link).toMatchObject({
      state: "pairing",
      qr: "fake-whatsapp-qr",
    });
  }, TIMEOUT);
  await onPhone("scan");
  await vi.waitFor(async () => {
    expect((await client.getPhoneCallsStatus()).link).toEqual({
      state: "connected",
      account: "+15550100",
    });
  }, TIMEOUT);
  return agentId;
}

async function callUser(
  agentId: string,
  brief: object = BRIEF,
): Promise<{ text: string; isError: boolean; callId: string | undefined }> {
  const mcp = new Client({ name: "phone-calls-e2e", version: "1.0.0" });
  clients.push(mcp);
  await mcp.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${context.daemon.port}/_internal/mcp/agents?callerAgentId=${agentId}`,
      ),
      { requestInit: ownerRequest(context.daemon.ownerEndpoint!) },
    ),
  );
  const result = await mcp.callTool({ name: "call_user", arguments: { ...brief } });
  return {
    text: result.content[0]?.type === "text" ? result.content[0].text : "",
    isError: result.isError === true,
    callId: (result.structuredContent as { callId?: string } | undefined)?.callId,
  };
}

async function latestCall(): Promise<PhoneCallRecord> {
  const [call] = (await context.client.getPhoneCallsStatus()).recent;
  return call;
}

async function waitForState(state: string): Promise<void> {
  await vi.waitFor(async () => expect((await latestCall())?.state).toBe(state), TIMEOUT);
}

/** What the agent was told, as its chat shows it. */
async function reportTo(agentId: string): Promise<string> {
  return vi.waitFor(async () => {
    const { entries } = await context.client.fetchAgentTimeline(agentId, { limit: 100 });
    const item = entries
      .map((entry) => entry.item)
      .find((entry) => entry.type === "tool_call" && entry.name === "phone_call_result");
    expect(item).toBeDefined();
    if (item?.type !== "tool_call" || item.detail.type !== "plain_text") {
      throw new Error("The outcome is not shown as plain text");
    }
    expect(item.detail.label).toBe("Which database");
    return item.detail.text ?? "";
  }, TIMEOUT);
}

/** Everything Paseo told the model aloud, oldest first. */
function paseoSaid(): string[] {
  return gateway.received
    .filter(({ type, channel }) => type.endsWith("context.append") && channel === "speakable")
    .map(({ content }) => (content as { text: string }[])[0].text);
}

async function waitUntilPaseoSaid(words: string): Promise<void> {
  await vi.waitFor(() => expect(paseoSaid().join("\n")).toContain(words), TIMEOUT);
}

async function waitUntilSaved(words: string): Promise<void> {
  const file = path.join(context.daemon.paseoHome, "phone-calls", "calls.json");
  await vi.waitFor(async () => expect(await readFile(file, "utf8")).toContain(words), TIMEOUT);
}

let turn = 0;
function userStartsTalking(): string {
  turn += 1;
  const id = `user_${turn}`;
  gateway.send({ type: "turn.created", turn: { id, role: "user" } });
  return id;
}

function userSays(text: string): void {
  const id = userStartsTalking();
  gateway.send({ type: "turn.done", turn: { id, role: "user", transcript: text } });
}

function voiceSays(text: string): void {
  turn += 1;
  const id = `voice_${turn}`;
  gateway.send({ type: "session.output_audio.delta", delta: tone(100, 24000).toString("base64") });
  gateway.send({ type: "turn.done", turn: { id, role: "assistant", transcript: text } });
}

function handOver(text: string): void {
  turn += 1;
  gateway.send({
    type: "delegation.created",
    item: { id: `item_${turn}`, content: [{ type: "input_text", text }] },
  });
}

async function startTalking(agentId: string): Promise<void> {
  const call = await callUser(agentId);
  expect(call).toMatchObject({ isError: false });
  await waitUntilPaseoSaid("The user picked up");
  await waitForState("talking");
}

// The fake program is a script with a shebang line, and calls are for Linux hosts.
describe.skipIf(process.platform === "win32")("phone calls", () => {
  test("an agent's questions are talked through, and it gets the decisions and the transcript", async () => {
    const agentId = await setUp();
    const call = await callUser(agentId);
    expect(call.isError).toBe(false);
    await waitUntilPaseoSaid("The user picked up");

    const [started] = (await helperCommands("started")).slice(-1);
    expect(started.allowed).toBe(OWNER);
    expect(
      (started.environment as string[]).filter((name) => /PASEO|TOKEN|KEY|ANTHROPIC/.test(name)),
    ).toEqual([]);
    const instructions = JSON.stringify(gateway.liveSessions[0]);
    expect(instructions).toContain("Postgres, because two hosts write at once.");
    expect(instructions).toContain("Storage work");

    // Sound goes both ways.
    await vi.waitFor(() => expect(gateway.heardPeak).toBeGreaterThan(6000), TIMEOUT);
    voiceSays("Hi, this is Paseo's assistant.");
    await vi.waitFor(async () => expect(await countPlayedBytes()).toBeGreaterThan(3000), TIMEOUT);

    userSays("Postgres please");
    handOver("QUESTION: What does hosting cost?");
    await waitUntilPaseoSaid("Noted for the agent");
    // One answer for two questions: the voice is asked to check before it may finish.
    handOver("FINISHED: Postgres.");
    await waitUntilPaseoSaid("Not finished yet");
    expect(await helperCommands("hangup")).toEqual([]);
    userSays("Yes, ship it tomorrow");
    handOver("FINISHED: Postgres. Ship tomorrow.");
    await waitUntilPaseoSaid("say one short goodbye");
    voiceSays("Goodbye!");

    const report = await reportTo(agentId);
    expect(report).toContain("the questions were settled");
    expect(report).toContain("Postgres. Ship tomorrow.");
    expect(report).toContain("- What does hosting cost?");
    expect(report).toContain("User: Postgres please\nUser: Yes, ship it tomorrow\nVoice: Goodbye!");
    expect(await latestCall()).toMatchObject({
      id: call.callId,
      agentId,
      state: "ended",
      outcome: "completed",
    });
    expect(await helperCommands("hangup")).toMatchObject([{ afterQueued: true }]);
  }, 60_000);

  test("sound that waits to be played is dropped when the user talks over it", async () => {
    await startTalking(await setUp());
    gateway.send({
      type: "session.output_audio.delta",
      delta: tone(2000, 24000).toString("base64"),
    });
    await vi.waitFor(
      async () => expect((await helperCommands("audio")).length).toBeGreaterThan(0),
      TIMEOUT,
    );
    userSays("Wait");
    await vi.waitFor(
      async () => expect(await helperCommands("clear_audio")).toHaveLength(1),
      TIMEOUT,
    );
    // The program's complaint about that is Paseo's business, not the user's.
    expect((await context.client.getPhoneCallsStatus()).link).toEqual({
      state: "connected",
      account: "+15550100",
    });
  }, 60_000);

  test.each([
    ["declined", "+15550112", "The user declined the call."],
    ["no_answer", "+15550113", "The user did not answer."],
    ["busy", "+15550114", "The user was on another call."],
  ])(
    "a call that is %s is reported, and the voice opened for it is closed",
    async (outcome, ownerNumber, words) => {
      const agentId = await setUp({ ownerNumber });
      expect((await callUser(agentId)).isError).toBe(false);
      const report = await reportTo(agentId);
      expect(report).toContain(words);
      expect(report).toContain("Ask your questions in your reply");
      expect(await latestCall()).toMatchObject({ outcome, answeredAt: null });
      expect((await context.client.getPhoneCallsStatus()).callsToday).toBe(1);
      expect(paseoSaid()).toEqual([]);
    },
    60_000,
  );

  test("a hang-up half way keeps what was said", async () => {
    const agentId = await setUp();
    await startTalking(agentId);
    userSays("Postgres, but I have to go");
    await waitUntilSaved("but I have to go");
    await onPhone("hang-up");
    const report = await reportTo(agentId);
    // No text model to judge by, so the report claims neither that it was settled nor that it was not.
    expect(report).toContain("Nobody summed it up");
    expect(report).toContain("The user hung up.");
    expect(await latestCall()).toMatchObject({ outcome: "ended" });
    expect(report).toContain("User: Postgres, but I have to go");
  }, 60_000);

  describe("with a voice like GPT Live, which hands over the user's own words", () => {
    const SUMMARY = "Database: Postgres. Ship tomorrow: yes.";

    /** Reads the transcript the way the text model is asked to. */
    function judge(transcript: string): Record<string, unknown> {
      const lines = transcript.split("\n").filter((line) => /^(User|Voice): /.test(line));
      const lastUser = lines.findLast((line) => line.startsWith("User: ")) ?? "";
      const isConfirmed = lines.includes("User: Yes, that is right.");
      return {
        state: isConfirmed ? "finished" : "open",
        summary: isConfirmed ? SUMMARY : "Database: Postgres.",
        openQuestions: [],
        lastWordsAsk: lastUser.endsWith("?"),
        saidGoodbye: lines.some((line) => /^Voice:.*goodbye/i.test(line)),
      };
    }

    /** GPT Live reports the hand-over first and writes the turn down later. */
    function userSaysAndIsHandedOver(text: string, handedOver = text): void {
      const id = userStartsTalking();
      handOver(handedOver);
      gateway.send({ type: "turn.done", turn: { id, role: "user", transcript: text } });
    }

    test("a question reaches the agent, and the user's yes ends the call", async () => {
      const agentId = await setUp();
      gateway.judge = judge;
      await startTalking(agentId);
      userSays("Postgres please");
      // Sometimes it hands over only the tail.
      userSaysAndIsHandedOver("What does hosting cost?", "hosting cost?");
      await waitUntilPaseoSaid("Noted for the agent");
      voiceSays("The agent will answer that. Postgres, and ship tomorrow. Is that right?");
      userSaysAndIsHandedOver("Yes, that is right.");
      await waitUntilPaseoSaid("If you have not said goodbye yet");
      voiceSays("Thanks, goodbye.");
      // The end of this turn never arrives.
      userStartsTalking();

      const report = await reportTo(agentId);
      expect(report).toContain("the questions were settled");
      expect(report).toContain(SUMMARY);
      expect(report).toContain("- What does hosting cost?");
      expect(report).not.toContain("- Yes, that is right.");
      expect(await latestCall()).toMatchObject({ outcome: "completed" });
    }, 60_000);

    test("a line that goes quiet after the goodbye is hung up, without another goodbye", async () => {
      const agentId = await setUp({ timings: { judgeQuietMs: 500 } });
      gateway.judge = judge;
      await startTalking(agentId);
      voiceSays("Postgres, and ship tomorrow?");
      userSays("Yes, that is right.");
      voiceSays("Thanks, goodbye.");
      userStartsTalking();
      expect(await reportTo(agentId)).toContain(SUMMARY);
      expect(paseoSaid()).toEqual([expect.stringContaining("The user picked up")]);
      expect(await helperCommands("hangup")).toMatchObject([{ afterQueued: true }]);
    }, 60_000);

    test("a user who hangs up right after the goodbye has settled it", async () => {
      const agentId = await setUp();
      gateway.judge = judge;
      await startTalking(agentId);
      voiceSays("Postgres, and ship tomorrow?");
      userSays("Yes, that is right.");
      voiceSays("Thanks, goodbye.");
      await waitUntilSaved("Thanks, goodbye.");
      await onPhone("hang-up");
      const report = await reportTo(agentId);
      expect(report).toContain("the questions were settled");
      expect(report).toContain(SUMMARY);
      expect(paseoSaid()).toEqual([expect.stringContaining("The user picked up")]);
    }, 60_000);

    test("a user who hangs up right after saying yes has settled it", async () => {
      const agentId = await setUp();
      gateway.judge = judge;
      await startTalking(agentId);
      voiceSays("Postgres, and ship tomorrow?");
      await waitUntilSaved("and ship tomorrow?");
      // The line drops before this turn is written down.
      userStartsTalking();
      handOver("Yes, that is right.");
      await waitUntilPaseoSaid("If you have not said goodbye yet");
      await onPhone("hang-up");
      const report = await reportTo(agentId);
      expect(report).toContain("the questions were settled");
      expect(report).toContain("User: Yes, that is right.");
    }, 60_000);

    test("a user who hangs up before the end has not, and the agent learns what was decided", async () => {
      const agentId = await setUp();
      gateway.judge = judge;
      await startTalking(agentId);
      userSays("Postgres, but I have to go");
      await waitUntilSaved("but I have to go");
      await onPhone("hang-up");
      const report = await reportTo(agentId);
      expect(report).toContain("ended before everything was settled. The user hung up.");
      expect(report).toContain("Database: Postgres.");
      expect(await latestCall()).toMatchObject({ outcome: "ended_early" });
    }, 60_000);
  });

  test("a call ends when nobody speaks", async () => {
    const agentId = await setUp({ timings: { quietMs: 200 } });
    await startTalking(agentId);
    expect(await reportTo(agentId)).toContain("picked up, but nobody spoke");
    expect(paseoSaid().filter((text) => text.includes("Nobody has spoken"))).toHaveLength(2);
  }, 60_000);

  test("the user can ask to be called later", async () => {
    const agentId = await setUp();
    await startTalking(agentId);
    userSays("Call me at five");
    handOver("LATER: at five this afternoon");
    await waitUntilPaseoSaid("say one short goodbye");
    voiceSays("Talk to you at five.");
    const report = await reportTo(agentId);
    expect(report).toContain("asked to be called at another time");
    expect(report).toContain("at five this afternoon");
  }, 60_000);

  test("when the call program dies the agent is told, and the number connects again", async () => {
    const agentId = await setUp();
    await startTalking(agentId);
    await onPhone("crash");
    expect(await reportTo(agentId)).toContain("The line was lost");
    await vi.waitFor(async () => {
      expect((await helperCommands("started")).length).toBeGreaterThanOrEqual(2);
      expect((await context.client.getPhoneCallsStatus()).link.state).toBe("connected");
    }, TIMEOUT);
  }, 60_000);

  test("a voice that drops is opened again, and one that is used up ends the call", async () => {
    const agentId = await setUp();
    await startTalking(agentId);
    userSays("Postgres");
    gateway.channel?.terminate();
    await waitUntilPaseoSaid("The line dropped for a moment");
    expect(JSON.stringify(gateway.liveSessions[1])).toContain('"text":"Postgres"');

    gateway.liveAnswers = ["used-up", "used-up", "used-up"];
    gateway.realtime = false;
    gateway.channel?.terminate();
    const report = await reportTo(agentId);
    expect(report).toContain("The ChatGPT account has used up its allowance until");
    expect(await latestCall()).toMatchObject({ outcome: "ended" });
  }, 60_000);

  test("without voice allowance the phone does not ring, and everyone is told until when", async () => {
    const agentId = await setUp();
    const { client } = context;
    await client.configurePhoneCalls({ timeZone: "Asia/Tokyo" });
    gateway.liveAnswers = ["cooling-down", "cooling-down", "cooling-down"];
    gateway.realtime = false;
    gateway.cooldownUntil = "2031-03-01T10:30:00Z";
    expect((await callUser(agentId)).isError).toBe(false);
    const usedUp =
      "The ChatGPT account has used up its allowance until 2031-03-01 19:30 (Asia/Tokyo). Codex agents on the same account use it too";
    expect(await reportTo(agentId)).toContain(usedUp);
    expect(await helperCommands("call")).toEqual([]);
    expect(await client.getPhoneCallsStatus()).toMatchObject({
      callsToday: 0,
      recent: [{ outcome: "failed", detail: usedUp }],
    });

    // The Realtime socket's refusal carries the time itself.
    gateway.liveAnswers = ["broken"];
    gateway.realtime = "cooling-down";
    gateway.cooldownUntil = null;
    await client.testPhoneCall();
    await vi.waitFor(
      async () =>
        expect(await latestCall()).toMatchObject({
          agentId: null,
          outcome: "failed",
          detail: expect.stringContaining(
            readClock(new Date(Date.now() + 30 * 60_000), "Asia/Tokyo").day,
          ),
        }),
      TIMEOUT,
    );
  }, 60_000);

  test("an agent is refused with the reason while the user's rules do not allow it", async () => {
    const agentId = await setUp();
    const otherId = await createAgent("Another task");
    const { client } = context;
    expect(await callUser(otherId)).toMatchObject({
      isError: true,
      text: expect.stringContaining("The user has not allowed you to call them"),
    });

    const hour = 60 * 60_000;
    await client.configurePhoneCalls({
      timeZone: "Asia/Tokyo",
      quietHours: {
        enabled: true,
        start: readClock(new Date(Date.now() - hour), "Asia/Tokyo").time,
        end: readClock(new Date(Date.now() + hour), "Asia/Tokyo").time,
      },
    });
    expect(await callUser(agentId)).toMatchObject({
      isError: true,
      text: expect.stringContaining("they take no calls from"),
    });

    await client.configurePhoneCalls({ enabled: false });
    expect(await callUser(agentId)).toMatchObject({
      isError: true,
      text: expect.stringContaining("has not turned phone calls on"),
    });
    expect(await helperCommands("call")).toEqual([]);

    // The user's own test call ignores the rules for agents.
    await client.testPhoneCall();
    await waitUntilPaseoSaid("The user picked up");
    expect((await client.getPhoneCallsStatus()).callsToday).toBe(0);
  }, 60_000);

  test("a second agent's call waits until the line is free", async () => {
    const first = await setUp();
    const second = await createAgent("Another task");
    await context.client.configurePhoneCalls({ allowedAgentIds: [first, second] });
    await startTalking(first);
    expect((await callUser(second)).isError).toBe(false);
    expect(await callUser(second)).toMatchObject({
      isError: true,
      text: expect.stringContaining("Your last call is not over yet"),
    });
    expect(await latestCall()).toMatchObject({ agentId: second, state: "waiting" });
    await onPhone("hang-up");
    await waitForState("talking");
    expect(await helperCommands("call")).toHaveLength(2);
  }, 60_000);

  test("a restart during a call still tells the agent, and the number stays linked", async () => {
    const agentId = await setUp();
    await startTalking(agentId);
    userSays("Postgres it is");
    await vi.waitFor(async () => expect((await latestCall()).state).toBe("talking"), TIMEOUT);
    await stopDaemon();
    await startDaemon();
    const report = await reportTo(agentId);
    expect(report).toContain("Paseo stopped before the call was over");
    expect(report).toContain("User: Postgres it is");
    await vi.waitFor(async () => {
      expect((await context.client.getPhoneCallsStatus()).link.state).toBe("connected");
    }, TIMEOUT);
  }, 60_000);

  test("unlinking forgets the number, and a link WhatsApp ended asks for a new one", async () => {
    await setUp();
    const { client } = context;
    await onPhone("log-out");
    await vi.waitFor(async () => {
      expect((await client.getPhoneCallsStatus()).link).toEqual({
        state: "logged_out",
        error: "WhatsApp suspended this number.",
      });
    }, TIMEOUT);

    await client.startPhoneCallsLink({ method: "code", phone: "+15550100" });
    await vi.waitFor(async () => {
      expect((await client.getPhoneCallsStatus()).link.code).toBe("ABCD-EFGH");
    }, TIMEOUT);
    await onPhone("scan");
    await vi.waitFor(async () => {
      expect((await client.getPhoneCallsStatus()).link.state).toBe("connected");
    }, TIMEOUT);

    expect((await client.unlinkPhoneCalls()).link).toEqual({ state: "unlinked" });
    await expect(client.testPhoneCall()).rejects.toThrow("No WhatsApp number is linked");
  }, 60_000);
});
