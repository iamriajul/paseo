// gateway/fast-text.ts — a short structured answer from the small text models CLIProxyAPI serves.
import type { z } from "zod";
import { generateMetadataOpenAIStructured } from "../metadata-openai-client.js";
import type { ResolvedGatewayConfig } from "./config.js";
import { listGatewayModelIds, pickFastTextModels } from "./model-ids.js";

export interface FastTextRequest<T> {
  gateway: ResolvedGatewayConfig;
  prompt: string;
  schema: z.ZodType<T>;
  schemaName: string;
  maxTokens: number;
  timeoutMs: number;
  /** All tries share it. */
  deadline: AbortSignal;
  fetchImpl?: typeof fetch;
}

/** `fetch` that also stops at `deadline`, so retries and further models share one. */
export function fetchUntil(deadline: AbortSignal, send: typeof fetch = fetch): typeof fetch {
  return (url, init) =>
    send(url, {
      ...init,
      signal: init?.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
    });
}

/** Asks the newest small model of each family in turn, until one answers. */
export async function generateWithFastModel<T>(request: FastTextRequest<T>): Promise<T> {
  const { gateway, deadline, fetchImpl, ...rest } = request;
  const models = pickFastTextModels(await listGatewayModelIds({ ...gateway, signal: deadline }));
  let lastError: unknown = new Error("CLIProxyAPI lists no text model");
  for (const model of models) {
    try {
      return await generateMetadataOpenAIStructured({
        ...rest,
        fetchImpl: fetchUntil(deadline, fetchImpl),
        baseUrl: `${gateway.baseUrl}/v1`,
        apiKey: gateway.apiKey,
        model,
        temperature: null,
      });
    } catch (error) {
      lastError = error;
      if (deadline.aborted) break;
    }
  }
  throw lastError;
}
