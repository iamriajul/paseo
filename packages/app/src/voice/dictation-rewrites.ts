import { useMemo } from "react";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostFeature } from "@/runtime/host-features";
import { translationLanguageName } from "./translation-languages";

/** What the host can do with a draft before it is sent. */
export interface DictationRewrites {
  polish: boolean;
  /** The language Translate writes in, or null when the host cannot translate. */
  translateTo: { code: string; name: string } | null;
}

export const NO_DICTATION_REWRITES: DictationRewrites = { polish: false, translateTo: null };

/** A rewrite needs a model: the custom metadata endpoint, or a small one from the Gateway. */
export function hasRewriteModel(
  config: Pick<MutableDaemonConfig, "metadataGeneration" | "features"> | null,
): boolean {
  if (!config) return false;
  if (config.features?.dictation.gatewayConfigured === true) return true;
  const endpoint = config.metadataGeneration?.customEndpoint;
  return Boolean(endpoint?.enabled && endpoint.baseUrl?.trim() && endpoint.model?.trim());
}

export function useDictationRewrites(serverId: string): DictationRewrites {
  const { config } = useDaemonConfig(serverId);
  const canPolish = useHostFeature(serverId, "voiceDictationPolish");
  const canTranslate = useHostFeature(serverId, "voiceDictationTranslate");
  const hasModel = hasRewriteModel(config);
  const code = config?.features?.dictation.translateTo;
  return useMemo(() => {
    if (!hasModel) return NO_DICTATION_REWRITES;
    return {
      polish: canPolish,
      translateTo: canTranslate && code ? { code, name: translationLanguageName(code) } : null,
    };
  }, [canPolish, canTranslate, code, hasModel]);
}
