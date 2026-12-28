import { afterEach, expect, test, vi } from "vitest";
import {
  createTempGithubRepoName,
  githubRepoTestsEnabled,
  TEMP_GITHUB_REPO_PREFIX,
} from "./temp-github-repo.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("a signed-in gh alone never lets a test create a GitHub repository", () => {
  vi.stubEnv("PASEO_GITHUB_REPO_E2E", "");
  expect(githubRepoTestsEnabled()).toBe(false);
  expect(() => createTempGithubRepoName("qa")).toThrow("PASEO_GITHUB_REPO_E2E=1");

  vi.stubEnv("PASEO_GITHUB_REPO_E2E", "1");
  expect(createTempGithubRepoName("qa")).toContain(`${TEMP_GITHUB_REPO_PREFIX}qa-`);
});
