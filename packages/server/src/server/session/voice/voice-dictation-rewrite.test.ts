import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { pickFastTextModels } from "../../agent/gateway/model-ids.js";
import {
  buildDictationPolishPrompt,
  buildDictationTranslatePrompt,
  rewriteDictation,
} from "./voice-dictation-rewrite.js";

interface ChatRequest {
  model: string;
  temperature?: number;
  messages: Array<{ content: string }>;
}

const closers: Array<() => void> = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function readBody(request: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of request) body += String(chunk);
  return body;
}

/** An OpenAI-compatible server on this machine, standing in for the Gateway or the endpoint. */
async function startModelServer(input: {
  models?: string[];
  answer: (request: ChatRequest) => { status: number; text: string };
}) {
  const requests: ChatRequest[] = [];
  const server = createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/v1/models") {
      response.end(JSON.stringify({ data: (input.models ?? []).map((id) => ({ id })) }));
      return;
    }
    const chat = JSON.parse(await readBody(request)) as ChatRequest;
    requests.push(chat);
    const { status, text } = input.answer(chat);
    response.statusCode = status;
    response.end(
      JSON.stringify(
        status === 200
          ? { choices: [{ message: { content: JSON.stringify({ text }) } }] }
          : { error: { message: text } },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => server.close());
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { requests, gateway: { baseUrl, apiKey: "test-key" } };
}

const translateToEnglish = (text: string) => buildDictationTranslatePrompt(text, "en");

describe("rewrite prompts", () => {
  test("name the target language and protect code", () => {
    const prompt = buildDictationTranslatePrompt("corrige src/app.ts", "pt-BR");
    expect(prompt).toContain("into Brazilian Portuguese");
    expect(prompt).toContain("Keep code, file names, paths, commands");
    expect(prompt).toContain("already in Brazilian Portuguese only gets that cleanup");
    expect(prompt).toContain("corrige src/app.ts");
  });

  test("polish keeps the user's meaning", () => {
    const prompt = buildDictationPolishPrompt("um can you, uh, fix the login bug");
    expect(prompt).toContain("um can you, uh, fix the login bug");
    expect(prompt).toContain("do not change the topic");
  });
});

describe("rewriteDictation", () => {
  test("uses the custom endpoint when it is set up, and leaves the Gateway alone", async () => {
    const endpoint = await startModelServer({ answer: () => ({ status: 200, text: "Hello" }) });
    const gateway = await startModelServer({ answer: () => ({ status: 200, text: "wrong" }) });
    const result = await rewriteDictation({
      text: "hola",
      buildPrompt: translateToEnglish,
      endpoint: { enabled: true, baseUrl: `${endpoint.gateway.baseUrl}/v1`, model: "local" },
      gateway: gateway.gateway,
    });
    expect(result).toEqual({ text: "Hello", error: null });
    expect(endpoint.requests.map((request) => request.model)).toEqual(["local"]);
    expect(gateway.requests).toEqual([]);
  });

  test("falls back to a small Gateway model, and to the next one when that fails", async () => {
    const { gateway, requests } = await startModelServer({
      models: ["claude-opus-5-6", "claude-haiku-5-5", "gemini-3-flash", "gpt-image-2"],
      answer: (request) =>
        request.model.includes("haiku")
          ? { status: 429, text: "quota used up" }
          : { status: 200, text: "Hello" },
    });
    const result = await rewriteDictation({
      text: "hola",
      buildPrompt: translateToEnglish,
      endpoint: { enabled: false },
      gateway,
    });
    expect(result).toEqual({ text: "Hello", error: null });
    expect(new Set(requests.map((request) => request.model))).toEqual(
      new Set(["claude-haiku-5-5", "gemini-3-flash"]),
    );
    expect(requests.every((request) => request.temperature === undefined)).toBe(true);
  });

  test("reports the reason when every model fails", async () => {
    const { gateway } = await startModelServer({
      models: ["claude-haiku-5-5"],
      answer: () => ({ status: 429, text: "quota used up" }),
    });
    const result = await rewriteDictation({
      text: "hola",
      buildPrompt: translateToEnglish,
      endpoint: null,
      gateway,
    });
    expect(result.error?.code).toBe("rewrite_failed");
    expect(result.error?.message).toContain("quota used up");
  });

  test("refuses empty text, and says what to set up when there is no model", async () => {
    const none = { buildPrompt: translateToEnglish, endpoint: null, gateway: null };
    expect((await rewriteDictation({ ...none, text: "  " })).error?.code).toBe("empty_text");
    expect((await rewriteDictation({ ...none, text: "hola" })).error?.code).toBe(
      "endpoint_not_configured",
    );
  });
});

describe("pickFastTextModels", () => {
  test("takes the newest small model of each family", () => {
    expect(
      pickFastTextModels([
        "claude-haiku-4-5-20251001",
        "claude-haiku-5-5",
        "gemini-3-flash-preview",
        "gemini-3.1-flash-image",
        "gpt-5.4-mini",
        "gpt-5.6-mini",
        "gpt-4o-mini-transcribe",
        "claude-opus-5-6",
      ]),
    ).toEqual(["claude-haiku-5-5", "gemini-3-flash-preview", "gpt-5.6-mini"]);
  });

  test("settles for the first text model when none is small", () => {
    expect(pickFastTextModels(["gpt-image-2", "claude-opus-5-6", "gpt-6"])).toEqual([
      "claude-opus-5-6",
    ]);
    expect(pickFastTextModels(["gpt-image-2"])).toEqual([]);
  });
});
