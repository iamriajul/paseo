import { describe, expect, test } from "vitest";
import { resolveLatestReleaseCli } from "./fork-release-cli.js";

function githubAnswering(response: Response) {
  const requests: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
  const fetchPage: typeof fetch = async (url, init) => {
    requests.push({ url: String(url), redirect: init?.redirect });
    return response;
  };
  return { requests, fetchPage };
}

function redirectTo(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

describe("resolveLatestReleaseCli", () => {
  test("names the CLI tarball of the fork's newest release", async () => {
    const github = githubAnswering(
      redirectTo("https://github.com/iamriajul/paseo/releases/tag/v0.22.908"),
    );

    await expect(resolveLatestReleaseCli("latest", github.fetchPage)).resolves.toBe(
      "https://github.com/iamriajul/paseo/releases/download/v0.22.908/getpaseo-cli-0.22.908.tgz",
    );
    expect(github.requests).toEqual([
      { url: "https://github.com/iamriajul/paseo/releases/latest", redirect: "manual" },
    ]);
  });

  test("fails instead of installing anything when no release answers", async () => {
    await expect(
      resolveLatestReleaseCli(
        "latest",
        githubAnswering(redirectTo("https://github.com/iamriajul/paseo/releases")).fetchPage,
      ),
    ).rejects.toThrow("No release found");
    await expect(
      resolveLatestReleaseCli(
        "latest",
        githubAnswering(new Response(null, { status: 503 })).fetchPage,
      ),
    ).rejects.toThrow("HTTP 503");
  });

  test("refuses a Nightly host: the fork publishes none", async () => {
    const github = githubAnswering(new Response(null, { status: 200 }));
    await expect(resolveLatestReleaseCli("nightly", github.fetchPage)).rejects.toThrow(
      "no Nightly releases",
    );
    expect(github.requests).toEqual([]);
  });
});
