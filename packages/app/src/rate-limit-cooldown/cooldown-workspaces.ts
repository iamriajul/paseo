import { createWorkspaceDeadlineSource } from "@/workspace-deadlines";

/**
 * Keeps a workspace while one of its agents waits out a rate limit and will resume by itself. The
 * host clears the cooldown when the user cancels the auto-resume, so a canceled one drops out.
 */
export const COOLDOWN_WORKSPACES = createWorkspaceDeadlineSource((agent) => {
  const at = Date.parse(agent.rateLimitCooldown?.scheduledFor ?? "");
  return Number.isNaN(at) ? null : at;
});
