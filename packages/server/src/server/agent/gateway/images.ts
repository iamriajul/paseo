// gateway/images.ts — CLIProxyAPI image generation (`POST /v1/images/generations`
// and `/v1/images/edits`) and the image models its `GET /v1/models` lists.
import { z } from "zod";
import { GatewayResponseError, requestGateway, type GatewayConnection } from "./request.js";

const MODEL_LIST_TIMEOUT_MS = 10_000;
/** Below the 300 s undici waits for response headers, so our own message is the one shown. */
export const GATEWAY_IMAGE_TIMEOUT_MS = 290_000;

const ModelListSchema = z.object({ data: z.array(z.object({ id: z.string() })) });
const ImageResponseSchema = z.object({
  data: z
    .array(z.object({ b64_json: z.string().min(1), revised_prompt: z.string().optional() }))
    .min(1),
});

export interface GatewayImageRequest {
  model: string;
  prompt: string;
  /** Data URLs of the images to edit or use as references. */
  images: string[];
  size?: string;
  quality?: string;
  background?: string;
}

export interface GatewayImage {
  data: string;
  revisedPrompt?: string;
}

interface GptImageModel {
  id: string;
  version: number[];
  isVariant: boolean;
}

function parseGptImageModel(id: string): GptImageModel | null {
  const match = /(?:^|\/)gpt-image-(\d+(?:\.\d+)*)(-.+)?$/i.exec(id);
  if (!match) return null;
  return { id, version: match[1]!.split(".").map(Number), isVariant: match[2] !== undefined };
}

function compareNewestFirst(a: GptImageModel, b: GptImageModel): number {
  for (let i = 0; i < Math.max(a.version.length, b.version.length); i += 1) {
    const difference = (b.version[i] ?? 0) - (a.version[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return Number(a.isVariant) - Number(b.isVariant);
}

/** The newest GPT image model, preferring the plain id over a variant of the same version. */
export function pickDefaultImageModel(imageModels: string[]): string | undefined {
  const [newest] = imageModels
    .map(parseGptImageModel)
    .filter((model) => model !== null)
    .toSorted(compareNewestFirst);
  return newest?.id ?? imageModels[0];
}

export async function listGatewayImageModels(gateway: GatewayConnection): Promise<string[]> {
  const payload = await requestGateway(gateway, "/v1/models", MODEL_LIST_TIMEOUT_MS);
  const parsed = ModelListSchema.safeParse(payload);
  if (!parsed.success) throw new Error("CLIProxyAPI returned an unreadable model list");
  return parsed.data.data
    .map((model) => model.id)
    .filter((id) => /image/i.test(id) && !/video/i.test(id));
}

export async function createGatewayImage(
  gateway: GatewayConnection,
  request: GatewayImageRequest,
): Promise<GatewayImage> {
  const { images, ...fields } = request;
  const payload = await requestGateway(
    gateway,
    images.length > 0 ? "/v1/images/edits" : "/v1/images/generations",
    GATEWAY_IMAGE_TIMEOUT_MS,
    images.length > 0
      ? { ...fields, images: images.map((image) => ({ image_url: image })) }
      : fields,
  ).catch((error: unknown) => {
    if (error instanceof GatewayResponseError && error.status === 404 && !error.explained) {
      throw new Error("Image generation is turned off on this CLIProxyAPI Gateway", {
        cause: error,
      });
    }
    throw error;
  });
  const parsed = ImageResponseSchema.safeParse(payload);
  if (!parsed.success) throw new Error("CLIProxyAPI answered without an image");
  const [image] = parsed.data.data;
  return { data: image!.b64_json, revisedPrompt: image!.revised_prompt };
}
