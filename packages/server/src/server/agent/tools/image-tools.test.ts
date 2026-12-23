import { readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { pickDefaultImageModel } from "../gateway/images.js";
import { registerImageTools, type ImageToolsOptions } from "./image-tools.js";
import type { PaseoToolExecutionContext, PaseoToolResult } from "./types.js";

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X1r0AAAAASUVORK5CYII=";

interface GatewayCall {
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown> | null;
}

interface Reply {
  status: number;
  body: unknown;
}

let directory: string;
let gateway: Server;
let calls: GatewayCall[];
let models: string[];
let imageReply: Reply;

beforeEach(async () => {
  directory = await createTempDir("paseo-image-tool-");
  calls = [];
  models = ["gpt-5.4", "gpt-image-2", "gpt-image-2.6-flare", "gpt-image-2.6", "grok-imagine-video"];
  imageReply = { status: 200, body: { data: [{ b64_json: PNG, revised_prompt: "A red fox" }] } };
  gateway = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += String(chunk);
    calls.push({
      path: request.url ?? "",
      authorization: request.headers.authorization,
      body: text ? z.record(z.string(), z.unknown()).parse(JSON.parse(text)) : null,
    });
    const reply =
      request.url === "/v1/models"
        ? { status: 200, body: { data: models.map((id) => ({ id })) } }
        : imageReply;
    response.writeHead(reply.status, { "content-type": "application/json" });
    response.end(reply.body === undefined ? undefined : JSON.stringify(reply.body));
  });
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  await new Promise((resolve) => gateway.close(resolve));
  await removeTempDir(directory);
});

async function generate(
  input: Record<string, unknown>,
  options: { showsToolImages?: boolean; context?: PaseoToolExecutionContext } = {},
): Promise<PaseoToolResult> {
  type Registration = Parameters<ImageToolsOptions["registerTool"]>;
  const registered: Registration[] = [];
  const { port } = gateway.address() as AddressInfo;
  registerImageTools({
    registerTool: (...registration) => registered.push(registration),
    getGateway: () => ({ baseUrl: `http://127.0.0.1:${port}`, apiKey: "gateway-key" }),
    resolveCallerCwd: () => directory,
    showsToolImages: () => options.showsToolImages ?? true,
    logger: createTestLogger(),
  });
  const [, config, handler] = registered[0]!;
  const schema = z.object(config.inputSchema as z.ZodRawShape);
  return handler(schema.parse(input) as Parameters<typeof handler>[0], options.context ?? {});
}

describe("generate_image", () => {
  it("generates with the newest GPT image model and returns the image and its file", async () => {
    const result = await generate({ prompt: "a fox", size: "1536x1024", quality: "high" });

    expect(calls).toEqual([
      { path: "/v1/models", authorization: "Bearer gateway-key", body: null },
      {
        path: "/v1/images/generations",
        authorization: "Bearer gateway-key",
        body: { model: "gpt-image-2.6", prompt: "a fox", size: "1536x1024", quality: "high" },
      },
    ]);
    const { path: file, ...details } = z
      .looseObject({ path: z.string() })
      .parse(result.structuredContent);
    expect(details).toEqual({
      model: "gpt-image-2.6",
      mimeType: "image/png",
      width: 1,
      height: 1,
      revisedPrompt: "A red fox",
    });
    expect((await readFile(file)).toString("base64")).toBe(PNG);
    expect(result.content).toEqual([
      { type: "text", text: expect.stringContaining(file) },
      { type: "image", data: PNG, mimeType: "image/png" },
    ]);
    expect(result.content[0]?.text).not.toContain("![");
    expect(JSON.stringify(result)).not.toContain("gateway-key");
  });

  it("gives an agent whose provider hides tool images a line that shows the file", async () => {
    const result = await generate({ prompt: "a fox" }, { showsToolImages: false });
    const { path: file } = z.looseObject({ path: z.string() }).parse(result.structuredContent);
    const [, link] = /!\[Image\]\((file:[^)]+)\)/.exec(result.content[0]?.text ?? "") ?? [];
    expect(fileURLToPath(link!)).toBe(file);
  });

  it("edits files from the agent's directory with the model it names", async () => {
    await writeFile(path.join(directory, "logo.png"), Buffer.from(PNG, "base64"));
    await generate({ prompt: "make it blue", images: ["logo.png"], model: "grok-imagine-image" });
    expect(calls).toEqual([
      {
        path: "/v1/images/edits",
        authorization: "Bearer gateway-key",
        body: {
          model: "grok-imagine-image",
          prompt: "make it blue",
          images: [{ image_url: `data:image/png;base64,${PNG}` }],
        },
      },
    ]);
  });

  it("never sends a file that is not an image to the Gateway", async () => {
    await writeFile(path.join(directory, "secret.png"), "API_KEY=1");
    await expect(generate({ prompt: "x", images: ["secret.png"] })).rejects.toThrow(
      "Not a PNG, JPEG or WebP image",
    );
    await expect(generate({ prompt: "x", images: ["missing.png"] })).rejects.toThrow(
      "Image not found",
    );
    expect(calls).toEqual([]);
  });

  it("passes on why the Gateway refused", async () => {
    imageReply = { status: 429, body: { error: { message: "Image quota used up" } } };
    await expect(generate({ prompt: "x" })).rejects.toThrow("429: Image quota used up");
    imageReply = { status: 404, body: undefined };
    await expect(generate({ prompt: "x" })).rejects.toThrow("turned off");
    imageReply = { status: 200, body: { data: [] } };
    await expect(generate({ prompt: "x" })).rejects.toThrow("without an image");
    models = ["gpt-5.4"];
    await expect(generate({ prompt: "x" })).rejects.toThrow("lists no image models");
  });

  it("stops when the agent cancels the call", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      generate({ prompt: "x" }, { context: { signal: controller.signal } }),
    ).rejects.toThrow("aborted");
  });
});

describe("pickDefaultImageModel", () => {
  it("compares versions as numbers and prefers the plain model over its variants", () => {
    expect(pickDefaultImageModel(["gpt-image-2.9", "codex/gpt-image-2.10-flare"])).toBe(
      "codex/gpt-image-2.10-flare",
    );
    expect(pickDefaultImageModel(["gpt-image-3-flare", "gpt-image-3", "gpt-image-2.6"])).toBe(
      "gpt-image-3",
    );
    expect(pickDefaultImageModel(["grok-imagine-image"])).toBe("grok-imagine-image");
  });
});
