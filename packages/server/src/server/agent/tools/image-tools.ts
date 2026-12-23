import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import { ensureValidJson } from "../../json-utils.js";
import {
  createGatewayImage,
  listGatewayImageModels,
  pickDefaultImageModel,
} from "../gateway/images.js";
import type { ResolvedGatewayConfig } from "../gateway/config.js";
import { readImageDimensions, sniffRasterMimeType } from "../image-dimensions.js";
import { preprocessImage, type ImageAttachment } from "../preprocess-image.js";
import {
  materializeProviderImage,
  renderProviderImageOutputAsAssistantMarkdown,
} from "../providers/provider-image-output.js";
import type { BuiltInToolName } from "./tool-metadata.js";
import {
  PaseoToolInputError,
  type PaseoToolConfig,
  type PaseoToolExecutionContext,
  type PaseoToolResult,
} from "./types.js";

const PROGRESS_INTERVAL_MS = 10_000;
const MAX_INPUT_IMAGES = 8;
const MAX_INPUT_IMAGE_BYTES = 20 * 1024 * 1024;
const EDITABLE_MIME_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp"]);

const inputSchema = {
  prompt: z.string().trim().min(1).describe("What to draw, or how to change the input images."),
  images: z
    .array(z.string().trim().min(1))
    .max(MAX_INPUT_IMAGES)
    .optional()
    .describe(
      "PNG, JPEG or WebP file paths to edit or use as references. Relative paths start at your working directory.",
    ),
  model: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Image model id. Omit for the newest GPT image model the Gateway lists."),
  size: z
    .string()
    .regex(/^(auto|\d+x\d+)$/)
    .optional()
    .describe("auto, or WIDTHxHEIGHT such as 1024x1024, 1536x1024 or 1024x1536."),
  quality: z.enum(["auto", "low", "medium", "high"]).optional(),
  background: z.enum(["auto", "opaque", "transparent"]).optional(),
};
type GenerateImageInput = z.infer<z.ZodObject<typeof inputSchema>>;

export interface ImageToolsOptions {
  registerTool: (
    name: BuiltInToolName,
    config: PaseoToolConfig,
    handler: (
      input: GenerateImageInput,
      context: PaseoToolExecutionContext,
    ) => Promise<PaseoToolResult>,
  ) => void;
  getGateway: () => ResolvedGatewayConfig | null | undefined;
  resolveCallerCwd: () => string | undefined;
  /** Whether the caller's provider puts images from tool results into the chat itself. */
  showsToolImages: () => boolean;
  logger: Logger;
}

async function readInputImage(filePath: string, cwd: string | undefined): Promise<string> {
  if (!cwd && !path.isAbsolute(filePath)) {
    throw new PaseoToolInputError(`Use an absolute path for ${filePath}`);
  }
  const absolutePath = path.resolve(cwd ?? "/", filePath);
  const stats = await stat(absolutePath).catch(() => null);
  if (!stats?.isFile()) throw new PaseoToolInputError(`Image not found: ${filePath}`);
  if (stats.size > MAX_INPUT_IMAGE_BYTES) {
    throw new PaseoToolInputError(`Image is larger than 20 MB: ${filePath}`);
  }
  const bytes = await readFile(absolutePath);
  const mimeType = sniffRasterMimeType(bytes);
  if (!mimeType || !EDITABLE_MIME_TYPES.has(mimeType)) {
    throw new PaseoToolInputError(`Not a PNG, JPEG or WebP image: ${filePath}`);
  }
  return `data:${mimeType};base64,${bytes.toString("base64")}`;
}

async function withProgress<T>(
  context: PaseoToolExecutionContext,
  run: () => Promise<T>,
): Promise<T> {
  // MCP clients give up on a silent call after their tool timeout, and an image can take minutes.
  const timer = context.notifyProgress
    ? setInterval(context.notifyProgress, PROGRESS_INTERVAL_MS)
    : undefined;
  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}

export function registerImageTools(options: ImageToolsOptions): void {
  /** The copy the agent sees, kept within provider image limits. The saved file stays full size. */
  const createPreview = async (image: ImageAttachment): Promise<ImageAttachment | null> => {
    try {
      return await preprocessImage({ image, logger: options.logger });
    } catch (error) {
      options.logger.warn({ err: error }, "Generated image has no preview");
      return null;
    }
  };

  options.registerTool(
    "generate_image",
    {
      title: "Generate image",
      description:
        "Generate an image from a prompt, or edit existing images, with the image models on the user's CLIProxyAPI Gateway. Returns the image and the path of its full-size file; copy that file into the workspace if the project needs it. It can take a few minutes and uses the user's image quota, so make one image per request unless asked for more.",
      inputSchema,
      outputSchema: {
        model: z.string(),
        path: z.string(),
        mimeType: z.string(),
        width: z.number().optional(),
        height: z.number().optional(),
        revisedPrompt: z.string().optional(),
      },
    },
    async (input, context) => {
      const config = options.getGateway();
      if (!config) throw new PaseoToolInputError("CLIProxyAPI is not set up on this host");
      const gateway = { ...config, signal: context.signal };
      const cwd = options.resolveCallerCwd();
      const images: string[] = [];
      for (const image of input.images ?? []) images.push(await readInputImage(image, cwd));

      const { model, generated } = await withProgress(context, async () => {
        const selected =
          input.model ?? pickDefaultImageModel(await listGatewayImageModels(gateway));
        if (!selected) throw new Error("CLIProxyAPI lists no image models");
        return {
          model: selected,
          generated: await createGatewayImage(gateway, {
            model: selected,
            prompt: input.prompt,
            images,
            size: input.size,
            quality: input.quality,
            background: input.background,
          }),
        };
      });

      const bytes = Buffer.from(generated.data, "base64");
      const mimeType = sniffRasterMimeType(bytes);
      if (!mimeType) throw new Error("CLIProxyAPI returned data that is not an image");
      const saved = await materializeProviderImage({ data: generated.data, mimeType });
      const preview = await createPreview({ data: generated.data, mimeType });
      const lines = [`Generated with ${model}. Full-size file: ${saved.path}`];
      if (preview && options.showsToolImages()) {
        lines.push("The user already sees the image in the chat; do not embed it again.");
      } else {
        const item = await renderProviderImageOutputAsAssistantMarkdown({ path: saved.path });
        if (item?.type === "assistant_message") {
          lines.push(
            `To show it to the user, put this on its own line in your reply: ${item.text.trim()}`,
          );
        }
      }
      return {
        content: [
          { type: "text", text: lines.join("\n") },
          ...(preview ? [{ type: "image", data: preview.data, mimeType: preview.mimeType }] : []),
        ],
        structuredContent: ensureValidJson({
          model,
          path: saved.path,
          mimeType,
          ...readImageDimensions(bytes),
          ...(generated.revisedPrompt ? { revisedPrompt: generated.revisedPrompt } : {}),
        }),
      };
    },
  );
}
