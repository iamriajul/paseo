import { isClaudeModel, type PromptCacheTtl } from "@getpaseo/protocol/agent-cache-warm";
import { estimateColdSendCost, resolveClaudeTokenPrices } from "@getpaseo/protocol/claude-pricing";
import type { ColdSendQuestion } from "@/hooks/use-settings/storage";
import { liveCacheRemainingMs } from "./cache-window-change";
import type { PromptCacheView } from "./use-prompt-cache";

/** The cheap model a cold agent compacts on before its own model writes the summary. */
export const COLD_SEND_COMPACT_MODEL_ID = "claude-haiku-5-5";
export const COLD_SEND_COMPACT_MODEL_LABEL = "Haiku 5.5";
export const COLD_SEND_COMPACT_THINKING_OPTION_ID = "max";

interface GuardedAgent {
  provider: string;
  modelId: string | null | undefined;
}

function isFirstPartyClaude(agent: GuardedAgent): boolean {
  return agent.provider === "claude" && isClaudeModel(agent.modelId);
}

function isHaikuModel(modelId: string | null | undefined): boolean {
  return (modelId ?? "").toLowerCase().includes("haiku");
}

/**
 * Time left on the live cache a model switch would drop, or null when the switch needs no
 * confirmation. The cache belongs to one model, so switching writes the whole context again on
 * the new one. It only asks while warm-up is keeping that cache alive.
 */
export function resolveModelSwitchGuard(input: {
  agent: GuardedAgent;
  nextModelId: string;
  view: Pick<PromptCacheView, "status" | "warmup">;
}): number | null {
  if (!isFirstPartyClaude(input.agent) || input.nextModelId === input.agent.modelId) return null;
  if (!input.view.warmup?.enabled) return null;
  return liveCacheRemainingMs(input.view.status);
}

/** Compacting loses detail, so the smart question asks only when it saves at least this share. */
const SMART_MIN_SAVING = 1 / 3;

/** Whether compacting first saves enough to be worth asking; false when the cost is not known. */
function savesByCompactingFirst(input: {
  modelId: string | null | undefined;
  contextTokens: number | null;
  minContextTokens: number;
  ttl: PromptCacheTtl;
}): boolean {
  const { contextTokens } = input;
  const agentPrices = resolveClaudeTokenPrices(input.modelId);
  const compactPrices = resolveClaudeTokenPrices(COLD_SEND_COMPACT_MODEL_ID);
  if (contextTokens === null || !agentPrices || !compactPrices) return false;
  if (contextTokens < input.minContextTokens) return false;
  const cost = estimateColdSendCost({
    contextTokens,
    agentPrices,
    compactPrices,
    ttl: input.ttl,
  });
  return cost.sendNowUsd - cost.compactFirstUsd >= cost.sendNowUsd * SMART_MIN_SAVING;
}

/**
 * Whether a message to this agent waits for confirmation: its cache has expired, so the message
 * writes the whole context again at its model's price. The user's setting decides how eager it is:
 * smart asks only when compacting first really saves, always asks at every expired cache. Haiku is already the cheap compaction
 * model, a slash command is not a prompt that needs the context, and right after a compaction
 * (the user's or the idle cap's) the message writes only the summary, so there is nothing to save.
 */
export function resolveColdSendGuard(input: {
  agent: GuardedAgent;
  text: string;
  view: Pick<PromptCacheView, "status" | "lastTurnCompacted">;
  question: ColdSendQuestion;
  minContextTokens: number;
  contextTokens: number | null;
  ttl: PromptCacheTtl;
  /** The host can compact on another model before it sends. */
  canCompactFirst: boolean;
}): boolean {
  if (input.question === "off") return false;
  if (!isFirstPartyClaude(input.agent) || isHaikuModel(input.agent.modelId)) return false;
  if (input.text.trimStart().startsWith("/")) return false;
  if (input.view.lastTurnCompacted) return false;
  if (input.view.status.kind !== "expired") return false;
  if (input.question === "always") return true;
  return (
    input.canCompactFirst &&
    savesByCompactingFirst({
      modelId: input.agent.modelId,
      contextTokens: input.contextTokens,
      minContextTokens: input.minContextTokens,
      ttl: input.ttl,
    })
  );
}

const CLAUDE_FAMILIES = ["opus", "fable", "mythos", "sonnet", "haiku"] as const;

/** "Opus" for claude-opus-5-5: the dialogs name the model the user picked, not its id. */
export function formatClaudeModelFamily(modelId: string | null | undefined): string {
  const lower = (modelId ?? "").toLowerCase();
  const family = CLAUDE_FAMILIES.find((candidate) => lower.includes(candidate));
  return family ? family.charAt(0).toUpperCase() + family.slice(1) : "Claude";
}
