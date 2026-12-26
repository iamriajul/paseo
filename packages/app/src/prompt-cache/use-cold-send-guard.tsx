import React, { type ReactElement, useCallback, useState } from "react";
import { promptCacheInputTokens } from "@getpaseo/protocol/agent-cache-warm";
import type { ComposerAttachment } from "@/attachments/types";
import type { ComposerCompactFirst } from "@/composer/actions";
import { useSettings } from "@/hooks/use-settings";
import { useHostFeature } from "@/runtime/host-features";
import type { Agent } from "@/stores/session-store";
import {
  COLD_SEND_COMPACT_MODEL_ID,
  COLD_SEND_COMPACT_THINKING_OPTION_ID,
  formatClaudeModelFamily,
  resolveColdSendGuard,
} from "./cache-guards";
import { ColdSendConfirm } from "./cold-send-confirm";
import { resolveNextMessageCost } from "./next-message-cost";
import { resolvePromptCacheView, usePromptCacheAgent } from "./use-prompt-cache";

export interface ColdSend {
  text: string;
  attachments: ComposerAttachment[];
  forceSend?: boolean;
}

const COMPACT_FIRST: ComposerCompactFirst = {
  model: COLD_SEND_COMPACT_MODEL_ID,
  thinkingOptionId: COLD_SEND_COMPACT_THINKING_OPTION_ID,
};

/**
 * Holds a message for confirmation when it would reach an expired cache. `intercept` returns true
 * when it held the message; `element` is the dialog to render while one is held.
 */
export function useColdSendGuard(input: {
  serverId: string;
  agentId: string;
  /** False where the composer has no agent of its own yet, such as a draft. */
  enabled: boolean;
  send: (message: ColdSend, compactFirst?: ComposerCompactFirst) => void;
}): { intercept: (message: ColdSend) => boolean; element: ReactElement | null } {
  const { serverId, agentId, enabled, send } = input;
  const agent = usePromptCacheAgent(serverId, agentId);
  const canCompactFirst = useHostFeature(serverId, "compactThenSend");
  const [held, setHeld] = useState<(ColdSend & { agentId: string }) | null>(null);
  const visible = held?.agentId === agentId ? held : null;
  const modelId = agent?.model ?? agent?.runtimeInfo?.model;
  const question = useSettings((settings) => settings.promptCacheColdSendQuestion);
  const minContextTokens = useSettings((settings) => settings.promptCacheColdSendMinTokens);

  const asks = useCallback(
    (target: Agent, text: string) => {
      // A blocked agent refuses the message, so there is nothing to compact for.
      if (target.promptCache?.missBlock) return false;
      const view = resolvePromptCacheView(target, Date.now());
      const cost = resolveNextMessageCost({ agent: target, view });
      return resolveColdSendGuard({
        agent: { provider: target.provider, modelId },
        text,
        view,
        question,
        minContextTokens,
        contextTokens: cost?.contextTokens ?? null,
        ttl: cost?.ttl ?? "5m",
        canCompactFirst,
      });
    },
    [canCompactFirst, minContextTokens, modelId, question],
  );

  const intercept = useCallback(
    (message: ColdSend) => {
      if (!enabled || !agent) return false;
      const guarded = asks(agent, message.text);
      if (guarded) setHeld({ ...message, agentId });
      return guarded;
    },
    [agent, agentId, asks, enabled],
  );

  const cancel = useCallback(() => setHeld(null), []);
  const sendAnyway = useCallback(() => {
    setHeld(null);
    if (visible) send(visible);
  }, [send, visible]);
  const compactFirst = useCallback(() => {
    setHeld(null);
    if (!visible) return;
    // Decided again on press: a warm-up or a turn may have made the cache live while the
    // dialog was open, and compacting a live cache would throw away detail for nothing.
    const stillCold = agent !== undefined && asks(agent, visible.text);
    send(visible, stillCold ? COMPACT_FIRST : undefined);
  }, [agent, asks, send, visible]);

  const element = visible ? (
    <ColdSendConfirm
      modelLabel={formatClaudeModelFamily(modelId)}
      contextTokens={
        agent?.promptCache ? promptCacheInputTokens(agent.promptCache.lastRequest) : null
      }
      onCompactFirst={canCompactFirst ? compactFirst : null}
      onCancel={cancel}
      onSend={sendAnyway}
    />
  ) : null;
  return { intercept, element };
}
