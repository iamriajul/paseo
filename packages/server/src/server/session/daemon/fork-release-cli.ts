import { RELEASES_URL } from "@getpaseo/protocol/release-repository";
import type { NpmDistTag } from "./npm-global-cli.js";

const LOOKUP_TIMEOUT_MS = 15_000;
const RELEASE_TAG_PATH = /\/releases\/tag\/v(\d+\.\d+\.\d+)$/;

/**
 * The URL of the CLI tarball in the fork's newest stable release. Its `@getpaseo/*` dependencies
 * point at the same release, so installing it installs the fork's daemon. GitHub answers
 * `releases/latest` with a redirect to the release's tag, which needs no API quota.
 */
export async function resolveLatestReleaseCli(
  distTag: NpmDistTag,
  fetchPage: typeof fetch = fetch,
): Promise<string> {
  if (distTag !== "latest") {
    throw new Error("This Paseo build has no Nightly releases. Install a stable release instead.");
  }
  const response = await fetchPage(`${RELEASES_URL}/latest`, {
    method: "HEAD",
    redirect: "manual",
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  });
  const version = RELEASE_TAG_PATH.exec(response.headers.get("location") ?? "")?.[1];
  if (!version) {
    throw new Error(`No release found at ${RELEASES_URL}/latest (HTTP ${response.status}).`);
  }
  return `${RELEASES_URL}/download/v${version}/getpaseo-cli-${version}.tgz`;
}
