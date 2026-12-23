// gateway/request.ts — one authenticated CLIProxyAPI call, with failures an agent can act on.
import { z } from "zod";

const ErrorResponseSchema = z.object({ error: z.object({ message: z.string().min(1) }) });

export interface GatewayConnection {
  baseUrl: string;
  apiKey: string;
  signal?: AbortSignal;
}

export class GatewayResponseError extends Error {
  readonly explained: boolean;

  constructor(
    readonly status: number,
    reason: string | undefined,
  ) {
    super(`CLIProxyAPI returned ${status}${reason ? `: ${reason}` : ""}`);
    this.name = "GatewayResponseError";
    this.explained = reason !== undefined;
  }
}

export async function requestGateway(
  gateway: GatewayConnection,
  path: string,
  timeoutMs: number,
  body?: FormData | Record<string, unknown>,
): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let response: Response;
  let payload: unknown;
  try {
    response = await fetch(`${gateway.baseUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${gateway.apiKey}`,
        ...(body === undefined || body instanceof FormData
          ? {}
          : { "Content-Type": "application/json" }),
      },
      ...(body === undefined
        ? {}
        : { body: body instanceof FormData ? body : JSON.stringify(body) }),
      signal: gateway.signal ? AbortSignal.any([gateway.signal, timeout]) : timeout,
    });
    payload = await response.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) return undefined;
      throw error;
    });
  } catch (error) {
    if (timeout.aborted) {
      throw new Error(`CLIProxyAPI did not answer within ${timeoutMs / 1000} seconds`, {
        cause: error,
      });
    }
    if (gateway.signal?.aborted) throw error;
    throw new Error("Could not reach CLIProxyAPI", { cause: error });
  }
  if (response.ok) return payload;
  const failure = ErrorResponseSchema.safeParse(payload);
  throw new GatewayResponseError(
    response.status,
    failure.success ? failure.data.error.message : undefined,
  );
}
