// gateway/model-ids.ts — the ids CLIProxyAPI's `GET /v1/models` lists, and which of them suit a
// short rewrite the user is waiting for.
import { z } from "zod";
import { requestGateway, type GatewayConnection } from "./request.js";

const MODEL_LIST_TIMEOUT_MS = 10_000;
const ModelListSchema = z.object({ data: z.array(z.object({ id: z.string() })) });

export async function listGatewayModelIds(gateway: GatewayConnection): Promise<string[]> {
  const payload = await requestGateway(gateway, "/v1/models", MODEL_LIST_TIMEOUT_MS);
  const parsed = ModelListSchema.safeParse(payload);
  if (!parsed.success) throw new Error("CLIProxyAPI returned an unreadable model list");
  return parsed.data.data.map((model) => model.id);
}

const NOT_FOR_TEXT = /image|video|audio|tts|speech|live|realtime|transcri|whisper|embed/i;
/** One entry per account type, so a used-up account leaves another to try. */
const FAST_FAMILIES = [/haiku/i, /gemini.*flash/i, /gpt.*(?:mini|nano)/i];

function readVersion(id: string): number[] {
  const withoutDate = id.replace(/\d{8}/g, "");
  return (withoutDate.match(/\d+/g) ?? []).map(Number);
}

function compareNewestFirst(a: string, b: string): number {
  const left = readVersion(a);
  const right = readVersion(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (right[i] ?? 0) - (left[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

/** The newest small model of each family, or the first text model when the Gateway has no small one. */
export function pickFastTextModels(ids: string[]): string[] {
  const textModels = ids.filter((id) => !NOT_FOR_TEXT.test(id));
  const fast = FAST_FAMILIES.flatMap(
    (family) => textModels.filter((id) => family.test(id)).toSorted(compareNewestFirst)[0] ?? [],
  );
  return fast.length > 0 ? fast : textModels.slice(0, 1);
}
