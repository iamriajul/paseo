import type { PaseoToolExecutionContext } from "./types.js";

const PROGRESS_INTERVAL_MS = 10_000;

export async function withProgress<T>(
  context: PaseoToolExecutionContext,
  run: () => Promise<T>,
): Promise<T> {
  // MCP clients give up on a silent call after their tool timeout.
  const timer = context.notifyProgress
    ? setInterval(context.notifyProgress, PROGRESS_INTERVAL_MS)
    : undefined;
  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}
