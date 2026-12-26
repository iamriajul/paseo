import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { i18n } from "@/i18n/i18next";
import { CacheMissLimitBanner } from "./cache-miss-limit-banner";

vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => false }));

const { theme, runtimeState } = vi.hoisted(() => ({
  runtimeState: {
    client: {
      clearPromptCacheMisses: vi.fn(),
    } as unknown as DaemonClient,
    isConnected: true,
  },
  theme: {
    spacing: { 1: 4, 2: 8, 3: 12, 4: 16 },
    fontSize: { sm: 12 },
    fontWeight: { semibold: "600" },
    borderRadius: { xl: 12 },
    borderWidth: { 1: 1 },
    colors: {
      surface1: "#111",
      foreground: "#fff",
      foregroundMuted: "#aaa",
      statusDanger: "#d8847b",
    },
  },
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
  withUnistyles: (Component: React.ComponentType<{ size?: number; color?: string }>) =>
    function Wrapped(props: { size?: number; color?: string }) {
      return <Component {...props} />;
    },
}));

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  return {
    View: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
      ReactModule.createElement("div", { "data-testid": testID }, children),
    Text: ({ children, testID }: { children?: React.ReactNode; testID?: string }) =>
      ReactModule.createElement("span", { "data-testid": testID }, children),
  };
});

vi.mock("lucide-react-native/icons/circle-stop", () => ({ default: () => null }));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ sessions: {} }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtimeState.client,
  useHostRuntimeIsConnected: () => runtimeState.isConnected,
}));

vi.mock("@/components/ui/button", async () => {
  const ReactModule = await import("react");
  return {
    Button: ({
      children,
      onPress,
      disabled,
      testID,
    }: {
      children?: React.ReactNode;
      onPress?: () => void;
      disabled?: boolean;
      testID?: string;
    }) =>
      ReactModule.createElement(
        "button",
        {
          type: "button",
          "data-testid": testID,
          disabled: disabled || undefined,
          onClick: () => !disabled && onPress?.(),
        },
        children,
      ),
  };
});

const BLOCK = { at: "2026-12-26T08:00:00.000Z", misses: 11, limit: 10 };

describe("CacheMissLimitBanner", () => {
  let container: HTMLElement;
  let root: Root;
  const clearMisses = vi.mocked(runtimeState.client.clearPromptCacheMisses);

  beforeEach(async () => {
    if (!i18n.isInitialized) await i18n.init();
    await i18n.changeLanguage("en");
    const dom = new JSDOM("<!doctype html><html><body></body></html>");
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("document", dom.window.document);
    container = dom.window.document.createElement("div");
    root = createRoot(container);
    clearMisses.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  function render(props: Partial<React.ComponentProps<typeof CacheMissLimitBanner>> = {}) {
    act(() =>
      root.render(
        <CacheMissLimitBanner serverId="server" agentId="agent-1" block={BLOCK} {...props} />,
      ),
    );
  }
  const clearButton = () =>
    container.querySelector<HTMLButtonElement>('[data-testid="cache-miss-limit-clear"]');

  it("says how often the agent missed, the limit, and that it was compacted", () => {
    render({ block: { ...BLOCK, compacted: true } });
    expect(container.textContent).toContain("Stopped after 11 cache misses");
    expect(container.textContent).toContain("this host allows 10");
    expect(container.textContent).toContain("compacted once");
  });

  it("clears the agent's misses from its button", async () => {
    clearMisses.mockResolvedValue({ requestId: "r", cleared: ["agent-1"], error: null });
    render();
    await act(async () => clearButton()?.click());
    expect(clearMisses).toHaveBeenCalledWith({ agentIds: ["agent-1"] });
  });

  it("reports a clear the host refused", async () => {
    clearMisses.mockResolvedValue({ requestId: "r", cleared: [], error: "not today" });
    const onToastError = vi.fn();
    render({ onToastError });
    await act(async () => clearButton()?.click());
    expect(onToastError).toHaveBeenCalledWith("not today");
  });

  it("offers no button in a read-only chat", () => {
    render({ readOnly: true });
    expect(clearButton()).toBeNull();
  });
});
