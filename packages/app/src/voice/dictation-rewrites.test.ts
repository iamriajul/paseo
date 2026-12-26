import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { describe, expect, it } from "vitest";
import { hasRewriteModel } from "./dictation-rewrites";

type Config = Parameters<typeof hasRewriteModel>[0];

function config(input: {
  gatewayConfigured?: boolean;
  customEndpoint?: MutableDaemonConfig["metadataGeneration"]["customEndpoint"];
}): Config {
  return {
    metadataGeneration: { providers: [], customEndpoint: input.customEndpoint },
    features: {
      dictation: {
        enabled: true,
        stt: { provider: "local" },
        gatewayConfigured: input.gatewayConfigured,
      },
      voiceMode: { enabled: true, stt: { provider: "local" }, tts: { provider: "local" } },
    },
  };
}

describe("hasRewriteModel", () => {
  it("accepts either the Gateway or a complete custom endpoint", () => {
    const endpoint = {
      enabled: true,
      baseUrl: "http://127.0.0.1:11434/v1",
      apiKey: "",
      model: "small",
    };
    expect(hasRewriteModel(config({ gatewayConfigured: true }))).toBe(true);
    expect(hasRewriteModel(config({ customEndpoint: endpoint }))).toBe(true);
  });

  it("offers nothing without a model to run it", () => {
    const endpoint = { enabled: true, baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "" };
    expect(hasRewriteModel(null)).toBe(false);
    expect(hasRewriteModel(config({ gatewayConfigured: false }))).toBe(false);
    expect(hasRewriteModel(config({ customEndpoint: endpoint }))).toBe(false);
  });
});
