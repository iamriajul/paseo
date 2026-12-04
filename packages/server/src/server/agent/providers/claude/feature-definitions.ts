import type {
  AgentOptionControl,
  AgentOptionSelectControl,
  AgentOptionToggleControl,
} from "../../agent-sdk-types.js";
import { isClaudeModel, resolvePromptCacheWindows } from "@getpaseo/protocol/agent-cache-warm";
import {
  claudeManifestModelSupportsFastMode,
  claudeManifestModelSupportsUltracode,
} from "./model-manifest.js";

export const CLAUDE_FAST_MODE_CONTROL: AgentOptionToggleControl = {
  type: "toggle",
  key: "fast_mode",
  label: "Fast",
  description: "Lower latency responses at higher token cost",
  tooltip: "Toggle fast mode",
  icon: "zap",
};

const CLAUDE_ULTRACODE_CONTROL: AgentOptionToggleControl = {
  type: "toggle",
  key: "ultracode",
  label: "Ultracode",
  description: "Let Claude plan workflows for substantive tasks",
  icon: "Workflow",
};

export const CLAUDE_PROMPT_CACHE_TTL_FEATURE_ID = "prompt_cache_ttl";
export const CLAUDE_PROMPT_CACHE_TTL_VALUES = ["default", "5m", "1h"] as const;

/**
 * A new agent on a first-party model starts with this Cache window. An explicit window has a
 * known expiry, which the cache countdown, warm-up and the expiry guards need; Automatic has none.
 * Agents created before this default keep the window they had.
 */
export const CLAUDE_NEW_AGENT_PROMPT_CACHE_TTL = "1h";

export const CLAUDE_CACHE_WARM_FEATURE_ID = "cache_warm";

export const CLAUDE_CACHE_WARM_CONTROL: AgentOptionToggleControl = {
  type: "toggle",
  key: CLAUDE_CACHE_WARM_FEATURE_ID,
  label: "Cache warm-up",
  description: "Keep prompt cache warm with idle pings",
  icon: "flame",
};

export const CLAUDE_PROMPT_CACHE_TTL_CONTROL: AgentOptionSelectControl = {
  type: "select",
  key: CLAUDE_PROMPT_CACHE_TTL_FEATURE_ID,
  label: "Cache window",
  description: "Cache write duration for this conversation",
  icon: "database",
  choices: [
    {
      value: "default",
      label: "Auto",
      description: "Claude Code chooses based on auth and usage limits",
    },
    { value: "5m", label: "5m", description: "Cheapest writes; cache cools in 5 minutes" },
    { value: "1h", label: "1h", description: "Premium writes; cache lasts an hour per request" },
  ],
};

/** The feature values a new agent starts with: the Cache window defaults to 1h when not chosen. */
export function withNewAgentPromptCacheTtl(input: {
  modelId: string | null | undefined;
  featureValues: Record<string, unknown> | undefined;
}): Record<string, unknown> | undefined {
  if (!isClaudeModel(input.modelId)) return input.featureValues;
  if (resolveClaudePromptCacheTtl(input.featureValues?.[CLAUDE_PROMPT_CACHE_TTL_FEATURE_ID])) {
    return input.featureValues;
  }
  return {
    ...input.featureValues,
    [CLAUDE_PROMPT_CACHE_TTL_FEATURE_ID]: CLAUDE_NEW_AGENT_PROMPT_CACHE_TTL,
  };
}

export function claudeModelSupportsFastMode(modelId: string | null | undefined): boolean {
  return claudeManifestModelSupportsFastMode(modelId);
}

export function buildClaudeControls(
  modelId: string | null | undefined,
  independentUltracode: boolean,
  promptCacheTtl?: unknown,
): AgentOptionControl[] {
  const ttl = resolveClaudePromptCacheTtl(promptCacheTtl) ?? "default";
  return [
    ...(claudeModelSupportsFastMode(modelId) ? [{ ...CLAUDE_FAST_MODE_CONTROL }] : []),
    ...(independentUltracode && claudeManifestModelSupportsUltracode(modelId)
      ? [{ ...CLAUDE_ULTRACODE_CONTROL }]
      : []),
    ...(isClaudeModel(modelId)
      ? [
          { ...CLAUDE_PROMPT_CACHE_TTL_CONTROL },
          ...(resolvePromptCacheWindows(ttl) !== null ? [{ ...CLAUDE_CACHE_WARM_CONTROL }] : []),
        ]
      : []),
  ];
}

/**
 * Validate a stored prompt_cache_ttl feature value. Returns undefined for
 * missing or unknown values so callers can hide the control or fall back to
 * Claude Code's automatic TTL.
 */
export function resolveClaudePromptCacheTtl(value: unknown): string | undefined {
  return typeof value === "string" &&
    (CLAUDE_PROMPT_CACHE_TTL_VALUES as readonly string[]).includes(value)
    ? value
    : undefined;
}
