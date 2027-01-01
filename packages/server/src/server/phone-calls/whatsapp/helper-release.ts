/**
 * The published call program this daemon runs. Its source is `packages/whatsapp-call`, and GitHub
 * builds it. To take a new one, change the version and both hashes together: a download whose
 * hash differs is thrown away.
 */
export const HELPER_RELEASE = {
  version: "0.1.0",
  sha256: {
    "linux-x64": "fa5468e9961c91afe3db304c620a9c49fbc57ab71bcfbf47a98acc78a705726e",
    "linux-arm64": "291eafd60d7a3d7f087b5edd32a82110d4ed45b2a86b77e6b9c183c2a631a8dd",
  },
} as const;

export type HelperTarget = keyof typeof HELPER_RELEASE.sha256;

export function resolveHelperTarget(platform: string, arch: string): HelperTarget | null {
  const target = `${platform}-${arch}`;
  return target === "linux-x64" || target === "linux-arm64" ? target : null;
}

export function helperDownloadUrl(version: string, target: HelperTarget): string {
  return `https://github.com/iamriajul/paseo/releases/download/whatsapp-call-v${version}/paseo-whatsapp-call-${target}`;
}
