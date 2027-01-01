import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { ensurePrivateDirectory } from "../../private-files.js";

const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const MAX_BYTES = 200 * 1024 * 1024;

export interface InstallHelperOptions {
  directory: string;
  fileName: string;
  url: string;
  sha256: string;
  signal: AbortSignal;
}

async function hashFile(file: string): Promise<string | null> {
  const hash = createHash("sha256");
  try {
    await pipeline(createReadStream(file), hash);
    return hash.digest("hex");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function download(options: InstallHelperOptions, destination: string): Promise<void> {
  const response = await fetch(options.url, {
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
  });
  if (!response.ok || !response.body) {
    throw new Error(`The call program could not be downloaded (HTTP ${response.status})`);
  }
  const hash = createHash("sha256");
  let size = 0;
  const check = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      hash.update(chunk);
      done(size > MAX_BYTES ? new Error("The call program is larger than expected") : null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body as ReadableStream),
    check,
    createWriteStream(destination, { mode: 0o600 }),
  );
  if (hash.digest("hex") !== options.sha256) {
    throw new Error("The downloaded call program is not the one this version of Paseo expects");
  }
}

/** Returns the path of the verified program, and downloads it when it is missing or changed. */
export async function installHelper(options: InstallHelperOptions): Promise<string> {
  const { directory, fileName } = options;
  ensurePrivateDirectory(directory);
  const file = path.join(directory, fileName);
  if ((await hashFile(file)) === options.sha256) return file;

  const partial = `${file}.${process.pid}.part`;
  try {
    await download(options, partial);
    await chmod(partial, 0o700);
    await rename(partial, file);
  } finally {
    await rm(partial, { force: true });
  }
  for (const old of await readdir(directory)) {
    if (old !== fileName) await rm(path.join(directory, old), { force: true });
  }
  return file;
}
