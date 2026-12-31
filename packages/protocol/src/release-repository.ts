/**
 * Fork: the GitHub repository whose releases this build updates from. The desktop updater, the
 * host's self-update, download links and the changelog all read it, so a fork build never
 * replaces itself with official Paseo. See docs/fork-decisions.md#updates-from-fork-releases.
 */
export const RELEASE_REPOSITORY = { owner: "iamriajul", repo: "paseo" } as const;

export const RELEASES_URL = `https://github.com/${RELEASE_REPOSITORY.owner}/${RELEASE_REPOSITORY.repo}/releases`;
