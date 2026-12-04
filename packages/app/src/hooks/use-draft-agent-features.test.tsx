/**
 * @vitest-environment jsdom
 */
import React, { type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentOptionControl, AgentSessionConfig } from "@getpaseo/protocol/agent-types";
import { useDraftProviderOptions } from "./use-draft-provider-options";

const { listProviderControls } = vi.hoisted(() => ({ listProviderControls: vi.fn() }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ listProviderControls }),
  useHostRuntimeIsConnected: () => true,
}));

vi.mock("./use-form-preferences", async (importActual) => ({
  ...(await importActual<typeof import("./use-form-preferences")>()),
  useFormPreferences: () => ({ preferences: {}, updatePreferences: async () => {} }),
}));

// Mirrors Claude: cache warm-up is listed only once a 5m or 1h Cache window is chosen.
function claudeControls(config: Pick<AgentSessionConfig, "providerOptions">): {
  controls: AgentOptionControl[];
  options: Record<string, unknown>;
} {
  const ttl = config.providerOptions?.prompt_cache_ttl;
  const resolvedTtl = typeof ttl === "string" ? ttl : "default";
  const controls: AgentOptionControl[] = [
    {
      type: "select",
      key: "prompt_cache_ttl",
      label: "Cache window",
      choices: [
        { value: "default", label: "Auto" },
        { value: "5m", label: "5m" },
        { value: "1h", label: "1h" },
      ],
    },
  ];
  const options: Record<string, unknown> = { prompt_cache_ttl: resolvedTtl };
  if (resolvedTtl === "5m" || resolvedTtl === "1h") {
    controls.push({
      type: "toggle",
      key: "cache_warm",
      label: "Cache warm-up",
    });
    options.cache_warm =
      typeof config.providerOptions?.cache_warm === "boolean"
        ? config.providerOptions.cache_warm
        : resolvedTtl === "5m";
  }
  return { controls, options };
}

function controlKeys(controls: readonly AgentOptionControl[] | undefined): string[] {
  return (controls ?? []).map((control) => control.key);
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe("useDraftProviderOptions", () => {
  // No global auto-cleanup in this app: unmount each hook so a feature fetch the last test
  // started cannot render after the file's jsdom window is torn down.
  afterEach(() => {
    cleanup();
  });

  it("lists the features the chosen values unlock and keeps the choice", async () => {
    listProviderControls.mockImplementation(async (config: AgentSessionConfig) =>
      claudeControls(config),
    );
    const { result } = renderHook(
      () =>
        useDraftProviderOptions({
          serverId: "server-1",
          provider: "claude",
          getProvider: () => "claude",
          cwd: "/repo",
          modeId: null,
          modelId: "claude-opus-5-5",
          thinkingOptionId: null,
        }),
      { wrapper },
    );

    await waitFor(() =>
      expect(controlKeys(result.current.optionControls?.controls)).toEqual(["prompt_cache_ttl"]),
    );

    act(() => result.current.setOption("prompt_cache_ttl", "5m"));

    await waitFor(() =>
      expect(controlKeys(result.current.optionControls?.controls)).toEqual([
        "prompt_cache_ttl",
        "cache_warm",
      ]),
    );
    expect(listProviderControls).toHaveBeenLastCalledWith(
      expect.objectContaining({ providerOptions: { prompt_cache_ttl: "5m" } }),
    );

    act(() => result.current.setOption("cache_warm", false));
    await waitFor(() =>
      expect(result.current.options).toEqual({ prompt_cache_ttl: "5m", cache_warm: false }),
    );
  });
});
