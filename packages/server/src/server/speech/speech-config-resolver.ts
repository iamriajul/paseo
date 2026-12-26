import { z } from "zod";

import type { PersistedConfig } from "../persisted-config.js";
import type { PaseoOpenAIConfig, PaseoSpeechConfig } from "../bootstrap.js";
import { resolveGatewayConfig } from "../agent/gateway/config.js";
import { resolveLocalSpeechConfig } from "./providers/local/config.js";
import { resolveOpenAiSpeechConfig } from "./providers/openai/config.js";
import {
  SpeechProviderIdSchema,
  SpeechSttProviderIdSchema,
  type RequestedSpeechProviders,
} from "./speech-types.js";

const OptionalSpeechProviderSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(SpeechProviderIdSchema)
  .optional();

const OptionalSpeechSttProviderSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(SpeechSttProviderIdSchema)
  .optional();

const OptionalBooleanFlagSchema = z
  .union([z.boolean(), z.string().trim().toLowerCase()])
  .optional()
  .transform((value) => {
    if (typeof value === "boolean") {
      return value;
    }
    if (value === undefined) {
      return undefined;
    }
    if (["1", "true", "yes", "y", "on"].includes(value)) {
      return true;
    }
    if (["0", "false", "no", "n", "off"].includes(value)) {
      return false;
    }
    return undefined;
  });

const RequestedSpeechProvidersSchema = z.object({
  dictationStt: OptionalSpeechSttProviderSchema.default("local"),
  voiceTurnDetection: OptionalSpeechProviderSchema.default("local"),
  voiceStt: OptionalSpeechSttProviderSchema.default("local"),
  voiceTts: OptionalSpeechProviderSchema.default("local"),
});

// Dictation is on unless turned off. Voice mode is opt-in: it downloads its own models and
// runs a hidden agent, so a host only pays for it once someone turns it on.
export const DICTATION_ENABLED_BY_DEFAULT = true;
export const VOICE_MODE_ENABLED_BY_DEFAULT = false;

function resolveOptionalBooleanFlag(value: unknown, fallback: boolean): boolean {
  return OptionalBooleanFlagSchema.parse(value) ?? fallback;
}

interface FeatureProviderInputs {
  configuredValue: string | undefined;
  enabled: boolean;
}

function firstSpeechDefinedValue<T>(values: Array<T | null | undefined>): T | undefined {
  for (const value of values) {
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  return undefined;
}

function buildFeatureProviderInputs(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): Record<keyof RequestedSpeechProviders, FeatureProviderInputs> {
  const voiceModeEnabled = resolveOptionalBooleanFlag(
    firstSpeechDefinedValue<string | boolean>([
      params.env.PASEO_VOICE_MODE_ENABLED,
      params.persisted.features?.voiceMode?.enabled,
    ]),
    VOICE_MODE_ENABLED_BY_DEFAULT,
  );
  return {
    dictationStt: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.PASEO_DICTATION_STT_PROVIDER,
        params.persisted.features?.dictation?.stt?.provider,
      ]),
      enabled: resolveOptionalBooleanFlag(
        firstSpeechDefinedValue<string | boolean>([
          params.env.PASEO_DICTATION_ENABLED,
          params.persisted.features?.dictation?.enabled,
        ]),
        DICTATION_ENABLED_BY_DEFAULT,
      ),
    },
    voiceTurnDetection: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.PASEO_VOICE_TURN_DETECTION_PROVIDER,
        params.persisted.features?.voiceMode?.turnDetection?.provider,
      ]),
      enabled: voiceModeEnabled,
    },
    voiceStt: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.PASEO_VOICE_STT_PROVIDER,
        params.persisted.features?.voiceMode?.stt?.provider,
      ]),
      enabled: voiceModeEnabled,
    },
    voiceTts: {
      configuredValue: firstSpeechDefinedValue<string>([
        params.env.PASEO_VOICE_TTS_PROVIDER,
        params.persisted.features?.voiceMode?.tts?.provider,
      ]),
      enabled: voiceModeEnabled,
    },
  };
}

function buildRequestedFeatureProvider<TProvider extends string>(
  inputs: FeatureProviderInputs,
  parsedValue: TProvider,
): { provider: TProvider; explicit: boolean; enabled: boolean } {
  return {
    provider: parsedValue,
    explicit: inputs.configuredValue !== undefined,
    enabled: inputs.enabled,
  };
}

export function resolveRequestedSpeechProviders(params: {
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): RequestedSpeechProviders {
  const featureProviders = buildFeatureProviderInputs(params);

  const parsed = RequestedSpeechProvidersSchema.parse({
    dictationStt: featureProviders.dictationStt.configuredValue ?? "local",
    voiceTurnDetection: featureProviders.voiceTurnDetection.configuredValue ?? "local",
    voiceStt: featureProviders.voiceStt.configuredValue ?? "local",
    voiceTts: featureProviders.voiceTts.configuredValue ?? "local",
  });

  return {
    dictationStt: buildRequestedFeatureProvider(featureProviders.dictationStt, parsed.dictationStt),
    voiceTurnDetection: buildRequestedFeatureProvider(
      featureProviders.voiceTurnDetection,
      parsed.voiceTurnDetection,
    ),
    voiceStt: buildRequestedFeatureProvider(featureProviders.voiceStt, parsed.voiceStt),
    voiceTts: buildRequestedFeatureProvider(featureProviders.voiceTts, parsed.voiceTts),
  };
}

/** A quiet live voice call is closed after this long. Zero keeps it open. */
export const DEFAULT_LIVE_REST_AFTER_SECONDS = 30;

/**
 * The live model hears and speaks by itself, so no voice models are downloaded or loaded. The
 * local detector ships with Paseo and is what hears the user while a quiet call rests.
 */
function toLiveVoiceProviders(
  requested: RequestedSpeechProviders,
  rests: boolean,
): RequestedSpeechProviders {
  return {
    ...requested,
    voiceTurnDetection: { provider: "local", explicit: false, enabled: rests },
    voiceStt: { ...requested.voiceStt, enabled: false },
    voiceTts: { ...requested.voiceTts, enabled: false },
  };
}

export function resolveSpeechConfig(params: {
  paseoHome: string;
  env: NodeJS.ProcessEnv;
  persisted: PersistedConfig;
}): {
  openai: PaseoOpenAIConfig | undefined;
  speech: PaseoSpeechConfig;
} {
  const requested = resolveRequestedSpeechProviders({
    env: params.env,
    persisted: params.persisted,
  });
  const useLiveVoice =
    requested.voiceStt.enabled !== false &&
    params.persisted.features?.voiceMode?.live?.enabled === true;
  const restAfterSeconds =
    params.persisted.features?.voiceMode?.live?.restAfterSeconds ?? DEFAULT_LIVE_REST_AFTER_SECONDS;
  const providers = useLiveVoice
    ? toLiveVoiceProviders(requested, restAfterSeconds > 0)
    : requested;

  const local = resolveLocalSpeechConfig({
    paseoHome: params.paseoHome,
    env: params.env,
    persisted: params.persisted,
    providers,
  });

  const openai = resolveOpenAiSpeechConfig({
    env: params.env,
    persisted: params.persisted,
    providers,
  });

  return {
    openai,
    speech: {
      providers,
      localModelsDir: local.modelsDir,
      sttLanguages: local.sttLanguages,
      ...(local.local ? { local: local.local } : {}),
      ...(useLiveVoice
        ? {
            liveVoice: {
              gateway: resolveGatewayConfig(params.persisted.agents?.cliproxyapi, params.env),
              restAfterMs: restAfterSeconds > 0 ? restAfterSeconds * 1000 : null,
            },
          }
        : {}),
    },
  };
}
