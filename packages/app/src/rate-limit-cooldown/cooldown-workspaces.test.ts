// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore, type Agent, type SessionState } from "@/stores/session-store";
import { useActiveWorkspaces } from "@/workspace-deadlines";
import { COOLDOWN_WORKSPACES } from "./cooldown-workspaces";

const NOW = Date.parse("2026-12-22T10:00:00.000Z");
const MINUTE = 60_000;

function agent(id: string, workspaceId: string, resumesInMs: number | null): Agent {
  return {
    id,
    workspaceId,
    provider: "codex",
    labels: {},
    rateLimitCooldown:
      resumesInMs === null ? null : { scheduledFor: new Date(NOW + resumesInMs).toISOString() },
  } as unknown as Agent;
}

function setAgents(...agents: Agent[]) {
  useSessionStore.setState({
    sessions: {
      host: { agents: new Map(agents.map((item) => [item.id, item])) } as unknown as SessionState,
    },
  });
}

describe("cooldown workspaces", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps workspaces with an agent that will resume, until it does", () => {
    setAgents(
      agent("a", "ws-soon", 5 * MINUTE),
      agent("b", "ws-idle", null),
      agent("c", "ws-mixed", null),
      agent("d", "ws-mixed", 60 * MINUTE),
    );
    const { result } = renderHook(() => useActiveWorkspaces(COOLDOWN_WORKSPACES, true));
    expect([...result.current.keys].sort()).toEqual(["host:ws-mixed", "host:ws-soon"]);
    act(() => {
      vi.advanceTimersByTime(5 * MINUTE + 100);
    });
    expect([...result.current.keys]).toEqual(["host:ws-mixed"]);
  });

  it("drops a workspace when its auto-resume is canceled", () => {
    setAgents(agent("a", "ws", 5 * MINUTE));
    const { result } = renderHook(() => useActiveWorkspaces(COOLDOWN_WORKSPACES, true));
    expect(result.current.keys.size).toBe(1);
    act(() => setAgents(agent("a", "ws", null)));
    expect(result.current.keys.size).toBe(0);
  });
});
