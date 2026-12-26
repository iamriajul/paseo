import os from "node:os";
import { isMainModule } from "./is-main-module.mjs";

const GIB = 1024 ** 3;

/**
 * Computes Gradle worker count and swap requirement from the runner's CPU and memory.
 * Keeps --max-workers=2 and 10 GB swap on GitHub's 4-vCPU / 16 GB standard runner,
 * scales workers up on larger runners, and skips swap when memory is 32 GB+.
 */
export function computeAndroidBuildResources({
  cpuCount = os.cpus().length,
  totalMemBytes = os.totalmem(),
} = {}) {
  const memGiB = Math.max(1, Math.ceil(totalMemBytes / GIB));
  const memBound = Math.max(1, Math.floor((memGiB - 8) / 3));
  const maxWorkers = Math.max(1, Math.min(Math.max(1, cpuCount), memBound));
  // Linux kernels reserve ~0.5-2 GiB, so a 32 GB VM reports ~30-31.8 GiB totalmem.
  const needsSwap = totalMemBytes / GIB < 28;
  return { maxWorkers, needsSwap, memGiB };
}

if (isMainModule(import.meta.url)) {
  const { maxWorkers, needsSwap, memGiB } = computeAndroidBuildResources();
  process.stdout.write(`max_workers=${maxWorkers}\nneeds_swap=${needsSwap}\nmem_gib=${memGiB}\n`);
}
