import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { Logger } from "pino";

import type { AgentModelDefinition } from "../../agent-sdk-types.js";
import {
  getClaudeCustomModelThinkingOptions,
  getClaudeManifestModels,
  normalizeClaudeManifestModelId,
  normalizeClaudeRuntimeModelId as normalizeClaudeManifestRuntimeModelId,
} from "./model-manifest.js";
import { decodeCliproxyClaudeModelId } from "../../gateway/models.js";
import { CLAUDE_FAMILY_ALIASES } from "@getpaseo/protocol/agent-cache-warm";

const CLAUDE_SETTINGS_MODEL_ENV_KEYS = [
  "ANTHROPIC_MODEL",
  "ANTHROPIC_SMALL_FAST_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
] as const;

export const CLAUDE_CUSTOM_MODEL_PIN_ENV_KEYS = [
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL",
  "CLAUDE_CODE_SUBAGENT_MODEL",
] as const;

export type ClaudeCustomModelPinEnvKey = (typeof CLAUDE_CUSTOM_MODEL_PIN_ENV_KEYS)[number];

export function getClaudeModels(claudeCodeVersion?: string): AgentModelDefinition[] {
  return getClaudeManifestModels(claudeCodeVersion);
}

export function resolveConfiguredClaudeModel(model: AgentModelDefinition): AgentModelDefinition {
  if (model.thinkingOptions !== undefined) return model;

  const manifestModelId = normalizeClaudeManifestModelId(model.id);
  const manifestModel = manifestModelId
    ? getClaudeModels().find((candidate) => candidate.id === manifestModelId)
    : undefined;
  if (manifestModel) {
    return manifestModel.thinkingOptions
      ? { ...model, thinkingOptions: manifestModel.thinkingOptions }
      : model;
  }
  return { ...model, thinkingOptions: getClaudeCustomModelThinkingOptions() };
}

export function findClaudeModel(
  modelId: string | null | undefined,
): AgentModelDefinition | undefined {
  const normalizedModelId = normalizeClaudeRuntimeModelId(modelId);
  if (!normalizedModelId) {
    return undefined;
  }
  return getClaudeModels().find((model) => model.id === normalizedModelId);
}

export function getClaudeContextWindowMaxTokens(
  modelId: string | null | undefined,
): number | undefined {
  if (modelId?.trim().toLowerCase().endsWith("[1m]")) {
    return 1_000_000;
  }
  return findClaudeModel(modelId)?.contextWindowMaxTokens;
}

export async function getClaudeModelsWithSettings(
  logger: Logger,
  configDir: string,
  claudeCodeVersion?: string,
  discoveredModelIds: ReadonlySet<string> = new Set(),
): Promise<AgentModelDefinition[]> {
  const hardcodedModels = getClaudeManifestModels(claudeCodeVersion, discoveredModelIds);
  const settingsModels = await readClaudeSettingsModels(logger, configDir);
  if (settingsModels.length === 0) {
    return hardcodedModels;
  }

  const models = [...hardcodedModels];

  for (const model of settingsModels) {
    const existingIndex = models.findIndex((candidate) => candidate.id === model.id);
    if (existingIndex !== -1) {
      const existing = models[existingIndex];
      if (existing?.isSelectable === false) {
        models[existingIndex] = { ...existing, ...model, isSelectable: true };
      }
      continue;
    }
    const manifestModel = getClaudeModels(claudeCodeVersion).find(
      (candidate) => candidate.id === model.id,
    );
    models.push(resolveConfiguredClaudeModel({ ...manifestModel, ...model }));
  }

  return models;
}

async function readClaudeSettingsModels(
  logger: Logger,
  configDir: string,
): Promise<AgentModelDefinition[]> {
  const settingsPath = path.join(configDir, "settings.json");

  let parsed: unknown;
  try {
    const rawSettings = await fs.readFile(settingsPath, "utf8");
    parsed = JSON.parse(rawSettings);
  } catch (error) {
    logger.debug({ err: error, settingsPath }, "Failed to read Claude settings models");
    return [];
  }

  if (!isRecord(parsed)) {
    logger.debug({ settingsPath }, "Claude settings.json is not an object");
    return [];
  }

  const models: AgentModelDefinition[] = [];
  addSettingsModel(models, parsed.model, "model");

  const env = parsed.env;
  if (env === undefined) {
    return models;
  }
  if (!isRecord(env)) {
    logger.debug({ settingsPath }, "Claude settings.json env is not an object");
    return models;
  }

  for (const envKey of CLAUDE_SETTINGS_MODEL_ENV_KEYS) {
    addSettingsModel(models, env[envKey], `env.${envKey}`);
  }

  return models;
}

function addSettingsModel(
  models: AgentModelDefinition[],
  value: unknown,
  settingsKey: string,
): void {
  if (typeof value !== "string") {
    return;
  }

  const id = value.trim();
  if (id.length === 0 || models.some((model) => model.id === id)) {
    return;
  }

  models.push({
    provider: "claude",
    id,
    label: id,
    description: `From Claude settings.json ${settingsKey}`,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Normalize a runtime model string (from SDK init message) to a known model ID.
 * Handles the `[1m]` suffix that the SDK appends for 1M context sessions.
 */
export function normalizeClaudeRuntimeModelId(value: string | null | undefined): string | null {
  return normalizeClaudeManifestRuntimeModelId(value);
}

/**
 * True when the selected model is a custom non-family ID that should pin Claude Code
 * family-alias / subagent env vars to itself.
 */
export function isClaudeCustomNonFamilyModel(modelId: string | null | undefined): boolean {
  const trimmed = typeof modelId === "string" ? modelId.trim() : "";
  if (!trimmed) {
    return false;
  }
  if (CLAUDE_FAMILY_ALIASES.has(trimmed.toLowerCase())) {
    return false;
  }
  // First-party catalog IDs and gateway-prefixed first-party forms normalize to a manifest ID.
  if (normalizeClaudeRuntimeModelId(trimmed)) {
    return false;
  }
  return true;
}

export function buildClaudeCustomModelEnvPins(
  modelId: string,
): Record<ClaudeCustomModelPinEnvKey, string> {
  const pins = {} as Record<ClaudeCustomModelPinEnvKey, string>;
  for (const key of CLAUDE_CUSTOM_MODEL_PIN_ENV_KEYS) {
    pins[key] = modelId;
  }
  return pins;
}

function hasNonEmptyEnvValue(value: string | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Fill missing Claude family/subagent pin env keys from a custom non-family selected model.
 * User-provided non-empty values are preserved. First-party/family models are a no-op.
 */
export function applyClaudeCustomModelEnvPins(
  env: NodeJS.ProcessEnv,
  modelId: string | null | undefined,
): NodeJS.ProcessEnv {
  if (!isClaudeCustomNonFamilyModel(modelId)) {
    return env;
  }
  const selectedModel = (modelId as string).trim();
  const pins = buildClaudeCustomModelEnvPins(selectedModel);
  let changed = false;
  const next: NodeJS.ProcessEnv = { ...env };
  for (const key of CLAUDE_CUSTOM_MODEL_PIN_ENV_KEYS) {
    if (hasNonEmptyEnvValue(next[key])) {
      continue;
    }
    next[key] = pins[key];
    changed = true;
  }
  return changed ? next : env;
}

/**
 * Claude Code declares what a pinned model supports and what to call it, instead of
 * guessing from the model id. On a gateway the id is not one Claude Code recognizes,
 * so without this it falls back to a Fable-branded row: the picker shows Fable and
 * commit trailers are attributed to Fable rather than the model that answered.
 *
 * `_SUPPORTED_CAPABILITIES` also caps effort. An unrecognized id otherwise gets
 * Claude Code's permissive default, which assumes every level is supported; naming
 * the capabilities a gateway model lacks is what stops the CLI from offering `max`
 * to a model that does not have it.
 */
export const CLAUDE_MODEL_CAPABILITY_ENV_KEYS = [
  "ANTHROPIC_CUSTOM_MODEL_OPTION_NAME",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION",
  "ANTHROPIC_CUSTOM_MODEL_OPTION_SUPPORTED_CAPABILITIES",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_NAME",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION",
  "ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES",
] as const;

export type ClaudeModelCapabilityEnvKey = (typeof CLAUDE_MODEL_CAPABILITY_ENV_KEYS)[number];

/**
 * Identity and capability env for a gateway model. Returns the given env unchanged
 * for a first-party or family model, or when the caller has no gateway label.
 */
export function applyClaudeGatewayModelIdentityEnv(
  env: NodeJS.ProcessEnv,
  options: { modelId: string | null | undefined; displayName: string; capabilities: string[] },
): NodeJS.ProcessEnv {
  if (!isClaudeCustomNonFamilyModel(options.modelId)) {
    return env;
  }
  const name = options.displayName.trim();
  if (!name) {
    return env;
  }
  const description = `${name} via gateway`;
  const capabilities = options.capabilities.join(",");
  const values: Record<ClaudeModelCapabilityEnvKey, string> = {
    ANTHROPIC_CUSTOM_MODEL_OPTION_NAME: name,
    ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION: description,
    ANTHROPIC_CUSTOM_MODEL_OPTION_SUPPORTED_CAPABILITIES: capabilities,
    ANTHROPIC_DEFAULT_FABLE_MODEL_NAME: name,
    ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION: description,
    ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES: capabilities,
  };

  let changed = false;
  const next: NodeJS.ProcessEnv = { ...env };
  for (const key of CLAUDE_MODEL_CAPABILITY_ENV_KEYS) {
    if (hasNonEmptyEnvValue(next[key])) {
      continue;
    }
    next[key] = values[key];
    changed = true;
  }
  return changed ? next : env;
}

export const CLAUDE_PROMPT_CACHE_TTL_ENV_KEY = "CLAUDE_CODE_PROMPT_CACHE_TTL";
export const CLAUDE_MAX_CONTEXT_TOKENS_ENV_KEY = "CLAUDE_CODE_MAX_CONTEXT_TOKENS";
export const CLAUDE_MAX_OUTPUT_TOKENS_ENV_KEY = "CLAUDE_CODE_MAX_OUTPUT_TOKENS";
export const CLAUDE_AUTO_COMPACT_WINDOW_ENV_KEY = "CLAUDE_CODE_AUTO_COMPACT_WINDOW";

export const CLAUDE_AUTO_COMPACT_THRESHOLD_PERCENT_MIN = 50;
export const CLAUDE_AUTO_COMPACT_THRESHOLD_PERCENT_MAX = 99;
export const CLAUDE_AUTO_COMPACT_THRESHOLD_PERCENT_DEFAULT = 90;

interface ClaudeProfileModelLimits {
  id: string;
  contextWindowMaxTokens?: number;
  maxOutputTokens?: number;
  autoCompactThresholdPercent?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  capabilities?: string[];
}

/**
 * Resolve the preferred context-window max for a selected Claude model.
 * Configured profile/additional model windows win over first-party catalog defaults.
 */
/** The window a profile or additional model configures, never a catalog or suffix guess. */
export function resolveConfiguredClaudeContextWindow(options: {
  modelId: string | null | undefined;
  profileModels?: ClaudeProfileModelLimits[];
}): number | undefined {
  const profileMatch = findProfileModel(options.modelId, options.profileModels);
  if (
    typeof profileMatch?.contextWindowMaxTokens === "number" &&
    Number.isFinite(profileMatch.contextWindowMaxTokens) &&
    profileMatch.contextWindowMaxTokens > 0
  ) {
    return Math.trunc(profileMatch.contextWindowMaxTokens);
  }
  return undefined;
}

export function resolveClaudeContextWindowMaxTokens(options: {
  modelId: string | null | undefined;
  profileModels?: ClaudeProfileModelLimits[];
}): number | undefined {
  const configured = resolveConfiguredClaudeContextWindow(options);
  if (configured !== undefined) {
    return configured;
  }

  const trimmed = typeof options.modelId === "string" ? options.modelId.trim() : "";
  if (!trimmed) {
    return undefined;
  }
  return getClaudeContextWindowMaxTokens(trimmed);
}

/**
 * Resolve the preferred max-output tokens for a selected Claude model.
 * Only profile/additional model config is used; first-party models keep Claude Code defaults.
 */
export function resolveClaudeMaxOutputTokens(options: {
  modelId: string | null | undefined;
  profileModels?: ClaudeProfileModelLimits[];
}): number | undefined {
  const profileMatch = findProfileModel(options.modelId, options.profileModels);
  if (
    typeof profileMatch?.maxOutputTokens === "number" &&
    Number.isFinite(profileMatch.maxOutputTokens) &&
    profileMatch.maxOutputTokens > 0
  ) {
    return Math.trunc(profileMatch.maxOutputTokens);
  }
  return undefined;
}
/**
 * Resolve the known input modalities for a selected Claude model.
 * Only profile/additional model config is used; unknown when unconfigured so
 * callers keep forwarding images.
 */
export function resolveClaudeInputModalities(options: {
  modelId: string | null | undefined;
  profileModels?: ClaudeProfileModelLimits[];
}): string[] | undefined {
  const profileMatch = findProfileModel(options.modelId, options.profileModels);
  if (!profileMatch?.inputModalities || profileMatch.inputModalities.length === 0) {
    return undefined;
  }
  return [...profileMatch.inputModalities];
}

/**
 * Apply CLAUDE_CODE_PROMPT_CACHE_TTL from the prompt_cache_ttl feature value.
 * "5m" and "1h" set the var; "default", missing, or invalid values leave it
 * unset so Claude Code applies its automatic TTL. User-provided env wins —
 * the var is only filled when absent.
 */
export function applyClaudePromptCacheTtlEnv(
  env: NodeJS.ProcessEnv,
  featureValues: Record<string, unknown> | undefined,
): NodeJS.ProcessEnv {
  const raw = featureValues?.["prompt_cache_ttl"];
  const ttl = raw === "5m" || raw === "1h" ? raw : undefined;
  if (ttl === undefined || hasNonEmptyEnvValue(env[CLAUDE_PROMPT_CACHE_TTL_ENV_KEY])) {
    return env;
  }
  return { ...env, [CLAUDE_PROMPT_CACHE_TTL_ENV_KEY]: ttl };
}

/**
 * Apply CLAUDE_CODE_MAX_CONTEXT_TOKENS from a configured context window.
 * Fill-if-missing by default; pass `{ overwrite: true }` when a profile/additional
 * model owns the window so ambient host env cannot keep a 200k assumed limit.
 */
export function applyClaudeMaxContextTokensEnv(
  env: NodeJS.ProcessEnv,
  contextWindowMaxTokens: number | undefined,
  options?: { overwrite?: boolean },
): NodeJS.ProcessEnv {
  return applyPositiveTokenEnv(
    env,
    CLAUDE_MAX_CONTEXT_TOKENS_ENV_KEY,
    contextWindowMaxTokens,
    options,
  );
}

/**
 * Fill-if-missing CLAUDE_CODE_MAX_OUTPUT_TOKENS from a configured max output.
 * Leave unset when unknown so Claude Code keeps its custom-model default.
 */
export function applyClaudeMaxOutputTokensEnv(
  env: NodeJS.ProcessEnv,
  maxOutputTokens: number | undefined,
  options?: { overwrite?: boolean },
): NodeJS.ProcessEnv {
  return applyPositiveTokenEnv(env, CLAUDE_MAX_OUTPUT_TOKENS_ENV_KEY, maxOutputTokens, options);
}

/**
 * Clamp a configured auto-compact threshold percent into the supported range.
 * Missing or invalid values fall back to the default.
 */
export function normalizeClaudeAutoCompactThresholdPercent(percent: number | undefined): number {
  if (
    typeof percent !== "number" ||
    !Number.isFinite(percent) ||
    percent < CLAUDE_AUTO_COMPACT_THRESHOLD_PERCENT_MIN ||
    percent > CLAUDE_AUTO_COMPACT_THRESHOLD_PERCENT_MAX
  ) {
    return CLAUDE_AUTO_COMPACT_THRESHOLD_PERCENT_DEFAULT;
  }
  return Math.trunc(percent);
}

/**
 * Compute CLAUDE_CODE_AUTO_COMPACT_WINDOW from a profile context window + percent.
 * Only profile-configured context windows participate (not first-party catalog defaults).
 */
export function resolveClaudeAutoCompactWindowTokens(options: {
  modelId: string | null | undefined;
  profileModels?: ClaudeProfileModelLimits[];
}): number | undefined {
  const profileMatch = findProfileModel(options.modelId, options.profileModels);
  const contextWindowMaxTokens = profileMatch?.contextWindowMaxTokens;
  if (
    typeof contextWindowMaxTokens !== "number" ||
    !Number.isFinite(contextWindowMaxTokens) ||
    contextWindowMaxTokens <= 0
  ) {
    return undefined;
  }
  const percent = normalizeClaudeAutoCompactThresholdPercent(
    profileMatch?.autoCompactThresholdPercent,
  );
  const windowTokens = Math.floor((Math.trunc(contextWindowMaxTokens) * percent) / 100);
  return windowTokens > 0 ? windowTokens : undefined;
}

/**
 * Fill-if-missing CLAUDE_CODE_AUTO_COMPACT_WINDOW from profile capacity settings.
 * Leaves Claude Code's own threshold math alone when no profile context window is set.
 */
export function applyClaudeAutoCompactWindowEnv(
  env: NodeJS.ProcessEnv,
  autoCompactWindowTokens: number | undefined,
  options?: { overwrite?: boolean },
): NodeJS.ProcessEnv {
  return applyPositiveTokenEnv(
    env,
    CLAUDE_AUTO_COMPACT_WINDOW_ENV_KEY,
    autoCompactWindowTokens,
    options,
  );
}

const CLAUDE_AUTO_COMPACT_WINDOW_PRESET_TOKENS: Record<string, number> = {
  "150k": 150_000,
  "200k": 200_000,
  "300k": 300_000,
  "400k": 400_000,
  "500k": 500_000,
  "600k": 600_000,
  "750k": 750_000,
};

/**
 * Resolve a token limit from the `auto_compact_window` provider option.
 * `"default"`, missing, or unknown values return undefined so Claude Code keeps
 * its model/profile default.
 */
export function resolveClaudeAutoCompactWindowOverrideTokens(
  featureValues: Record<string, unknown> | undefined,
): number | undefined {
  const raw = featureValues?.["auto_compact_window"];
  if (typeof raw !== "string") {
    return undefined;
  }
  return CLAUDE_AUTO_COMPACT_WINDOW_PRESET_TOKENS[raw];
}

/**
 * Apply CLAUDE_CODE_AUTO_COMPACT_WINDOW from an explicit `auto_compact_window`
 * provider option (typically configured on an Agent Profile). Overwrites any
 * default window when set; leaves `env` untouched when unset or `"default"`.
 */
export function applyClaudeAutoCompactWindowOverrideEnv(
  env: NodeJS.ProcessEnv,
  featureValues: Record<string, unknown> | undefined,
): NodeJS.ProcessEnv {
  const tokens = resolveClaudeAutoCompactWindowOverrideTokens(featureValues);
  if (tokens === undefined) {
    return env;
  }
  return applyClaudeAutoCompactWindowEnv(env, tokens, { overwrite: true });
}

/**
 * Claude Code reports an assumed window (often 200K) for unrecognized custom model IDs.
 * Never shrink a configured profile window to that guess; still allow a larger reported
 * window (first-party 1M sessions).
 */
export function preferConfiguredClaudeContextWindow(
  configured: number | undefined,
  reported: number | undefined,
): number | undefined {
  const configuredTokens = positiveTokenCount(configured);
  const reportedTokens = positiveTokenCount(reported);
  if (configuredTokens === undefined) {
    return reportedTokens;
  }
  if (reportedTokens === undefined) {
    return configuredTokens;
  }
  return Math.max(configuredTokens, reportedTokens);
}

function positiveTokenCount(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.trunc(value);
}

function profileModelIdTail(id: string): string {
  const slash = id.lastIndexOf("/");
  return slash === -1 ? id : id.slice(slash + 1);
}

function profileModelIdsMatch(selected: string, candidate: string): boolean {
  if (selected === candidate) {
    return true;
  }
  const selectedLower = selected.toLowerCase();
  const candidateLower = candidate.toLowerCase();
  if (selectedLower === candidateLower) {
    return true;
  }
  return profileModelIdTail(selectedLower) === profileModelIdTail(candidateLower);
}

function findProfileModel(
  modelId: string | null | undefined,
  profileModels: ClaudeProfileModelLimits[] | undefined,
): ClaudeProfileModelLimits | undefined {
  const trimmed = typeof modelId === "string" ? modelId.trim() : "";
  if (!trimmed || !profileModels || profileModels.length === 0) {
    return undefined;
  }
  return (
    profileModels.find((model) => model.id === trimmed) ??
    profileModels.find((model) => profileModelIdsMatch(trimmed, model.id))
  );
}

function applyPositiveTokenEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  value: number | undefined,
  options?: { overwrite?: boolean },
): NodeJS.ProcessEnv {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return env;
  }
  if (!options?.overwrite && hasNonEmptyEnvValue(env[key])) {
    return env;
  }
  return {
    ...env,
    [key]: String(Math.trunc(value)),
  };
}

/**
 * Placeholder model values Claude Code writes on frames with no real inference behind them.
 * These are not models and must never be displayed.
 */
const CLAUDE_PLACEHOLDER_MODEL_IDS = new Set(["<synthetic>"]);

/**
 * Resolve a model id observed on a Claude assistant frame, for display.
 *
 * Prefers the manifest-normalized id so equivalent spellings collapse (a dated alias and a
 * gateway prefix are the same model), but falls back to the raw string when the manifest does
 * not know it. The fallback matters: Claude Code is an Anthropic-compatible client, so subagents
 * routinely report models that are not Anthropic's — Z.AI GLM ids via `ANTHROPIC_BASE_URL`
 * (docs/custom-providers.md) among them. Manifest-only resolution would blank the model for
 * exactly those users.
 *
 * A `[1m]` suffix is preserved where it names its own manifest entry. Models such as Fable 5
 * that only have a 1M entry normalize the retired suffixed spelling to the canonical ID.
 *
 * Returns null for placeholders and empty values, meaning "not observed".
 */
export function resolveObservedClaudeModelId(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed || CLAUDE_PLACEHOLDER_MODEL_IDS.has(trimmed)) {
    return null;
  }
  // Gateway wire IDs (claude-fable-5-dd-*) decode to the raw catalog ID so
  // observed models match the picker; anything else falls back to raw.
  return decodeCliproxyClaudeModelId(normalizeClaudeManifestRuntimeModelId(trimmed) ?? trimmed);
}
