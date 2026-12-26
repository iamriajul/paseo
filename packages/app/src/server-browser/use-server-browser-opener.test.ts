// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  isDesktopApp: false,
  serverBrowserEnabled: true,
  newTabTarget: "auto" as string | undefined,
  openHostTabCalls: [] as Array<{ url: string; workspaceId: string; serverId: string }>,
}));

vi.mock("@/constants/platform", () => ({
  getIsElectron: () => state.isDesktopApp,
}));

vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({
    config:
      state.newTabTarget === undefined
        ? null
        : { serverBrowser: { newTabTarget: state.newTabTarget } },
    isLoading: false,
    patchConfig: vi.fn(),
  }),
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => ({ serverBrowserOpenTab: vi.fn() }),
}));

vi.mock("./store", () => ({
  isServerBrowserEnabled: () => state.serverBrowserEnabled,
}));

vi.mock("./host-tabs", () => ({
  openHostTab: vi.fn(async (input: { url: string; workspaceId: string; serverId: string }) => {
    state.openHostTabCalls.push({
      url: input.url,
      workspaceId: input.workspaceId,
      serverId: input.serverId,
    });
    return "sb-1";
  }),
}));

import { shouldOpenInServerBrowser, useServerBrowserUrlOpener } from "./use-server-browser-opener";

beforeEach(() => {
  state.isDesktopApp = false;
  state.serverBrowserEnabled = true;
  state.newTabTarget = "auto";
  state.openHostTabCalls = [];
});

describe("shouldOpenInServerBrowser", () => {
  it("never opens in the server browser while the server browser is off", () => {
    for (const target of ["auto", "server", "desktop"] as const) {
      for (const isDesktopApp of [false, true]) {
        expect(
          shouldOpenInServerBrowser({ serverBrowserEnabled: false, target, isDesktopApp }),
        ).toBe(false);
      }
    }
  });

  it("opens in the desktop app's Browser on desktop and server browser elsewhere under Automatic", () => {
    expect(
      shouldOpenInServerBrowser({
        serverBrowserEnabled: true,
        target: "auto",
        isDesktopApp: true,
      }),
    ).toBe(false);
    expect(
      shouldOpenInServerBrowser({
        serverBrowserEnabled: true,
        target: "auto",
        isDesktopApp: false,
      }),
    ).toBe(true);
  });

  it("always opens in the server browser under Server", () => {
    expect(
      shouldOpenInServerBrowser({
        serverBrowserEnabled: true,
        target: "server",
        isDesktopApp: true,
      }),
    ).toBe(true);
    expect(
      shouldOpenInServerBrowser({
        serverBrowserEnabled: true,
        target: "server",
        isDesktopApp: false,
      }),
    ).toBe(true);
  });

  it("opens in the desktop app's Browser on desktop and server browser where there is none under Desktop", () => {
    expect(
      shouldOpenInServerBrowser({
        serverBrowserEnabled: true,
        target: "desktop",
        isDesktopApp: true,
      }),
    ).toBe(false);
    expect(
      shouldOpenInServerBrowser({
        serverBrowserEnabled: true,
        target: "desktop",
        isDesktopApp: false,
      }),
    ).toBe(true);
  });
});

describe("useServerBrowserUrlOpener", () => {
  it("routes desktop clicks through Automatic, Server, and Desktop according to host config", () => {
    state.isDesktopApp = true;
    const openFocused = vi.fn();

    const { result, rerender } = renderHook(() =>
      useServerBrowserUrlOpener({
        serverId: "srv-1",
        workspaceId: "ws-1",
        openFocused,
      }),
    );

    expect(result.current("http://localhost:3000")).toBe(false);
    expect(state.openHostTabCalls).toHaveLength(0);

    state.newTabTarget = "server";
    rerender();
    expect(result.current("http://localhost:3000")).toBe(true);
    expect(state.openHostTabCalls).toEqual([
      { serverId: "srv-1", workspaceId: "ws-1", url: "http://localhost:3000" },
    ]);

    state.newTabTarget = "desktop";
    rerender();
    expect(result.current("http://localhost:4000")).toBe(false);
    expect(state.openHostTabCalls).toHaveLength(1);
  });

  it("uses server browser on web/phone across Automatic, Server, and Desktop while server browser is on", () => {
    state.isDesktopApp = false;
    const openFocused = vi.fn();
    const { result, rerender } = renderHook(() =>
      useServerBrowserUrlOpener({
        serverId: "srv-1",
        workspaceId: "ws-1",
        openFocused,
      }),
    );

    for (const target of ["auto", "server", "desktop"] as const) {
      state.newTabTarget = target;
      rerender();
      expect(result.current(`http://localhost:3000/${target}`)).toBe(true);
    }
    expect(state.openHostTabCalls.map((call) => call.url)).toEqual([
      "http://localhost:3000/auto",
      "http://localhost:3000/server",
      "http://localhost:3000/desktop",
    ]);

    state.serverBrowserEnabled = false;
    expect(result.current("http://localhost:3000/off")).toBe(false);
  });
});
