import { useCallback } from "react";
import {
  CACHE_AUTO_COMPACT_FEATURE_ID,
  CACHE_AUTO_COMPACT_MIN_TOKENS_FEATURE_ID,
  promptCacheInputTokens,
  resolveCacheAutoCompactEnabled,
  resolveCacheAutoCompactMinTokens,
} from "@getpaseo/protocol/agent-cache-warm";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type { Agent } from "@/stores/session-store";
import { usePromptCacheAgent } from "./use-prompt-cache";

export interface PromptCacheAutoCompact {
  /** Compact instead of expiring at the warm-up idle cap. */
  enabled: boolean;
  /** Whether the agent's own choice decides, rather than the host default. */
  overridden: boolean;
  /** Host setting "Compact at the warm-up cap": what every agent without its own choice does. */
  hostDefault: boolean;
  /** Context the cache holds now; null before any request. */
  contextTokens: number | null;
  /** The context is large enough that the cap would compact rather than expire. */
  largeEnough: boolean;
  /** Context size from which the cap compacts: the agent's own, else the host's, else 200k. */
  minTokens: number;
}

/** Pure for tests: what the pill shows about compacting at the cap. */
export function resolvePromptCacheAutoCompact(input: {
  agent: Pick<Agent, "cacheAutoCompact" | "cacheAutoCompactMinTokens" | "promptCache"> | undefined;
  hostDefault: boolean | undefined;
  hostMinTokens?: number;
}): PromptCacheAutoCompact {
  const lastRequest = input.agent?.promptCache?.lastRequest;
  const contextTokens = lastRequest ? promptCacheInputTokens(lastRequest) : null;
  const minTokens = resolveCacheAutoCompactMinTokens({
    explicitValue: input.agent?.cacheAutoCompactMinTokens,
    hostDefault: input.hostMinTokens,
  });
  return {
    enabled: resolveCacheAutoCompactEnabled({
      explicitValue: input.agent?.cacheAutoCompact,
      hostDefault: input.hostDefault,
    }),
    overridden: typeof input.agent?.cacheAutoCompact === "boolean",
    hostDefault: input.hostDefault === true,
    contextTokens,
    largeEnough: contextTokens !== null && contextTokens >= minTokens,
    minTokens,
  };
}

/** Kept apart from usePromptCache so only the pill subscribes to the host config. */
export function usePromptCacheAutoCompact(
  serverId: string,
  agentId: string,
): PromptCacheAutoCompact & {
  toggle: () => Promise<void>;
  /** Makes this agent's choice the host default, for every agent without its own. */
  makeDefault: () => Promise<void>;
  /** Null on a host that compacts from a fixed size. */
  setMinTokens: ((minTokens: number) => Promise<void>) | null;
} {
  const client = useHostRuntimeClient(serverId);
  const agent = usePromptCacheAgent(serverId, agentId);
  const { config, patchConfig } = useDaemonConfig(serverId);
  const state = resolvePromptCacheAutoCompact({
    agent,
    hostDefault: config?.cacheAutoCompact,
    hostMinTokens: config?.cacheAutoCompactMinTokens,
  });
  const canSetMinTokens = useHostFeature(serverId, "cacheMissLimit");
  const { enabled } = state;
  const toggle = useCallback(async () => {
    if (!client) return;
    await client.setAgentFeature(agentId, CACHE_AUTO_COMPACT_FEATURE_ID, !enabled);
  }, [client, agentId, enabled]);
  const makeDefault = useCallback(async () => {
    await patchConfig({ cacheAutoCompact: enabled });
  }, [patchConfig, enabled]);
  const setMinTokens = useCallback(
    async (minTokens: number) => {
      if (!client) return;
      await client.setAgentFeature(agentId, CACHE_AUTO_COMPACT_MIN_TOKENS_FEATURE_ID, minTokens);
    },
    [client, agentId],
  );
  return {
    ...state,
    toggle,
    makeDefault,
    setMinTokens: canSetMinTokens && client ? setMinTokens : null,
  };
}
