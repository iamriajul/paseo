// Single namespace for temporary GitHub repos created by Paseo tests.
// Bulk cleanup relies on this prefix being unmistakable — never reuse `paseo-`
// (collides with real repos like `paseo`, `paseo-website`).
export const TEMP_GITHUB_REPO_PREFIX = "paseotmp-";

/**
 * Tests that create real repositories on the signed-in GitHub account run only when asked for:
 * being signed in to `gh` is not consent.
 */
export function githubRepoTestsEnabled(): boolean {
  return process.env.PASEO_GITHUB_REPO_E2E === "1";
}

export function createTempGithubRepoName(category: string): string {
  if (!githubRepoTestsEnabled()) {
    throw new Error("Set PASEO_GITHUB_REPO_E2E=1 to let tests create GitHub repositories");
  }
  const rand = Math.random().toString(16).slice(2, 8);
  return `${TEMP_GITHUB_REPO_PREFIX}${category}-${Date.now()}-${rand}`;
}
