import { createHash } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";
import { installHelper } from "./helper-install.js";
import { HELPER_RELEASE } from "./helper-release.js";

const PROGRAM = "#!/bin/sh\necho ready\n";
const sha256 = createHash("sha256").update(PROGRAM).digest("hex");

let directory: string;
let server: Server;
let served: string;
let downloads: number;

beforeEach(async () => {
  directory = await createTempDir("paseo-helper-install-");
  served = PROGRAM;
  downloads = 0;
  server = createServer((_request, response) => {
    downloads += 1;
    response.end(served);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await removeTempDir(directory);
});

function install(): Promise<string> {
  return installHelper({
    directory,
    fileName: "helper-2",
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/helper`,
    sha256,
    signal: new AbortController().signal,
  });
}

test("the published call program is pinned to a real file", () => {
  for (const hash of Object.values(HELPER_RELEASE.sha256)) expect(hash).toMatch(/^[0-9a-f]{64}$/);
});

test("the program is downloaded once, made runnable, and replaces an older one", async () => {
  await writeFile(path.join(directory, "helper-1"), "old");
  const file = await install();
  expect(await readFile(file, "utf8")).toBe(PROGRAM);
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o700);
  expect(await readdir(directory)).toEqual(["helper-2"]);
  await install();
  expect(downloads).toBe(1);
});

test("a file with another hash is never kept, and a changed one is downloaded again", async () => {
  served = "something else";
  await expect(install()).rejects.toThrow("not the one this version of Paseo expects");
  expect(await readdir(directory)).toEqual([]);

  served = PROGRAM;
  const file = await install();
  await writeFile(file, "changed");
  expect(await readFile(await install(), "utf8")).toBe(PROGRAM);
  expect(downloads).toBe(3);
});
