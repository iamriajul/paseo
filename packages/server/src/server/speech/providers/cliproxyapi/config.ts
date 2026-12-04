import { z } from "zod";

import { resolveGatewayConfig } from "../../../agent/gateway/config.js";
import type { PersistedConfig } from "../../../persisted-config.js";
import type { STTConfig } from "../openai/stt.js";

/** Built-in ChatGPT dictation model served by CLIProxyAPI's POST /v1/audio/transcriptions. */
export const DEFAULT_CLIPROXYAPI_STT_MODEL = "chatgpt-transcribe";
export const CLIPROXYAPI_STT_MODEL_ENV = "PASEO_CLIPROXYAPI_STT_MODEL";

const OptionalFiniteNumberSchema = z
  .union([z.number(), z.string().trim().min(1)])
  .pipe(z.coerce.number<string | number>().finite())
  .optional();

function firstString(...values: (string | undefined)[]): string | undefined {
  return values.map((value) => value?.trim()).find((value) => Boolean(value));
}

type Features = NonNullable<PersistedConfig["features"]>;
type SttSite = NonNullable<NonNullable<Features["dictation"]>["stt"]>;

/**
 * Resolves STT credentials and endpoint from the daemon's configured CLIProxyAPI gateway
 * (`agents.cliproxyapi` or `PASEO_CLIPROXYAPI_*`) for sites using `provider: "cliproxyapi"`.
 */
export function resolveCliProxyApiSttConfig(params: {
  site: SttSite | undefined;
  persisted: PersistedConfig;
  env: NodeJS.ProcessEnv;
}): Partial<STTConfig> | undefined {
  const gateway = resolveGatewayConfig(params.persisted.agents?.cliproxyapi, params.env);
  if (!gateway) return undefined;

  const config = params.site?.provider === "cliproxyapi" ? params.site : undefined;
  const baseUrl = gateway.baseUrl.endsWith("/v1") ? gateway.baseUrl : `${gateway.baseUrl}/v1`;
  const model =
    firstString(params.env[CLIPROXYAPI_STT_MODEL_ENV], config?.model) ??
    DEFAULT_CLIPROXYAPI_STT_MODEL;
  const confidenceThreshold = OptionalFiniteNumberSchema.parse(
    firstString(params.env.STT_CONFIDENCE_THRESHOLD) ?? config?.confidenceThreshold,
  );

  return {
    apiKey: gateway.apiKey,
    baseUrl,
    model,
    providerId: "cliproxyapi",
    ...(confidenceThreshold !== undefined ? { confidenceThreshold } : {}),
  };
}
