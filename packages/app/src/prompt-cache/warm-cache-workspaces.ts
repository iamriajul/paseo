import { createWorkspaceDeadlineSource } from "@/workspace-deadlines";
import { resolvePromptCacheExpiresAtMs } from "./use-prompt-cache";

/**
 * Keeps a workspace until its warmest cache expires: a child or a second chat holds a cache that
 * costs as much to lose as the active agent's.
 */
export const WARM_CACHE_WORKSPACES = createWorkspaceDeadlineSource(resolvePromptCacheExpiresAtMs);
