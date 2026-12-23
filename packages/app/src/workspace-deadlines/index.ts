import { useEffect, useMemo, useState } from "react";
import { isSideQuestionAgent } from "@getpaseo/protocol/agent-labels";
import { useSessionStore, type Agent } from "@/stores/session-store";

export interface ActiveWorkspaces {
  /** `serverId:workspaceId` of every workspace with at least one agent whose deadline is ahead. */
  keys: ReadonlySet<string>;
  /** When the set next shrinks: the soonest of those workspaces to pass. Null when it is empty. */
  nextDeadlineMs: number | null;
}

/** What a sidebar filter keeps a workspace for: an agent's cache expiry, its cooldown end. */
export interface WorkspaceDeadlineSource {
  readDeadlineMs: (agent: Agent) => number | null;
  /**
   * One host's index per `agents` map. The store replaces the map when an agent changes, so a host
   * is re-indexed only then, not on every store update the hook's selector runs for.
   */
  indexByAgents: WeakMap<ReadonlyMap<string, Agent>, Map<string, number>>;
}

export function createWorkspaceDeadlineSource(
  readDeadlineMs: WorkspaceDeadlineSource["readDeadlineMs"],
): WorkspaceDeadlineSource {
  return { readDeadlineMs, indexByAgents: new WeakMap() };
}

export function workspaceDeadlineKey(serverId: string, workspaceId: string): string {
  return `${serverId}:${workspaceId}`;
}

/**
 * Each workspace's latest deadline. Any agent counts, not only the workspace's active one.
 * Archived agents and side questions do not.
 */
export function indexWorkspaceDeadlines(
  source: WorkspaceDeadlineSource,
  hosts: ReadonlyArray<{ serverId: string; agents: Iterable<Agent> }>,
): Map<string, number> {
  const deadlines = new Map<string, number>();
  for (const host of hosts) {
    for (const agent of host.agents) {
      if (agent.archivedAt || !agent.workspaceId || isSideQuestionAgent(agent)) continue;
      const deadlineMs = source.readDeadlineMs(agent);
      if (deadlineMs === null) continue;
      const key = workspaceDeadlineKey(host.serverId, agent.workspaceId);
      deadlines.set(key, Math.max(deadlines.get(key) ?? deadlineMs, deadlineMs));
    }
  }
  return deadlines;
}

export function selectActiveWorkspaces(
  deadlines: ReadonlyMap<string, number>,
  nowMs: number,
): ActiveWorkspaces {
  const keys = new Set<string>();
  let nextDeadlineMs: number | null = null;
  for (const [key, deadlineMs] of deadlines) {
    if (deadlineMs <= nowMs) continue;
    keys.add(key);
    if (nextDeadlineMs === null || deadlineMs < nextDeadlineMs) nextDeadlineMs = deadlineMs;
  }
  return { keys, nextDeadlineMs };
}

function hostDeadlines(
  source: WorkspaceDeadlineSource,
  serverId: string,
  agents: ReadonlyMap<string, Agent>,
): Map<string, number> {
  const cached = source.indexByAgents.get(agents);
  if (cached) return cached;
  const deadlines = indexWorkspaceDeadlines(source, [{ serverId, agents: agents.values() }]);
  source.indexByAgents.set(agents, deadlines);
  return deadlines;
}

const NO_WORKSPACES: ActiveWorkspaces = { keys: new Set(), nextDeadlineMs: null };
// setTimeout runs at once past 2^31-1 ms; a weekly quota reset fits, a longer wait re-arms.
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * The workspaces a source keeps across every connected host. The selector returns a string, so the
 * caller re-renders only when the set changes, and a timer re-reads it when the soonest deadline
 * passes; nothing ticks each second.
 */
export function useActiveWorkspaces(
  source: WorkspaceDeadlineSource,
  enabled: boolean,
): ActiveWorkspaces {
  "use no memo";
  const [tick, setTick] = useState(0);
  const signature = useSessionStore((state) => {
    if (!enabled) return "";
    const deadlines = new Map<string, number>();
    for (const [serverId, session] of Object.entries(state.sessions)) {
      for (const [key, deadlineMs] of hostDeadlines(source, serverId, session.agents)) {
        deadlines.set(key, deadlineMs);
      }
    }
    const active = selectActiveWorkspaces(deadlines, Date.now());
    return JSON.stringify([active.nextDeadlineMs, [...active.keys].sort()]);
  });
  const active = useMemo((): ActiveWorkspaces => {
    if (!signature) return NO_WORKSPACES;
    const [nextDeadlineMs, keys] = JSON.parse(signature) as [number | null, string[]];
    return { keys: new Set(keys), nextDeadlineMs };
  }, [signature]);
  useEffect(() => {
    if (active.nextDeadlineMs === null) return;
    const timeout = setTimeout(
      () => setTick((value) => value + 1),
      Math.min(MAX_TIMEOUT_MS, Math.max(0, active.nextDeadlineMs - Date.now()) + 50),
    );
    return () => clearTimeout(timeout);
  }, [active.nextDeadlineMs, tick]);
  return active;
}
