import { AgentAttachmentSchema } from "@getpaseo/protocol/messages";
import { z } from "zod";
import type { WorkspaceComposerAttachment } from "@/attachments/types";

const BrowserElementSchema = z.object({
  kind: z.literal("browser_element"),
  attachment: z.object({
    url: z.string(),
    selector: z.string(),
    tag: z.string(),
    text: z.string(),
    outerHTML: z.string(),
    computedStyles: z.record(z.string(), z.string()),
    boundingRect: z.object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    }),
    reactSource: z
      .object({
        fileName: z.string().nullable(),
        lineNumber: z.number().nullable(),
        columnNumber: z.number().nullable(),
        componentName: z.string().nullable(),
      })
      .nullable(),
    parentChain: z.array(z.string()),
    children: z.array(z.string()),
    comment: z.string().optional(),
    formatted: z.string(),
  }),
});

const PullRequestContextSchema = z.object({
  kind: z.enum([
    "forge.change_request_comment",
    "forge.change_request_review",
    "forge.change_request_check",
    "github.pull_request_comment",
    "github.pull_request_review",
    "github.pull_request_check",
  ]),
  id: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  text: z.string(),
  url: z.string().nullable().optional(),
});

const ChatHistorySchema = z.object({
  kind: z.literal("chat_history"),
  id: z.string(),
  attachment: AgentAttachmentSchema.refine((attachment) => attachment.type === "text"),
  source: z.object({
    serverId: z.string(),
    agentId: z.string(),
    boundaryMessageId: z.string().nullable().optional(),
    boundaryCursor: z.object({ epoch: z.string(), seq: z.number() }).nullable().optional(),
    itemCount: z.number().optional(),
  }),
});

const SharedWorkspaceAttachmentSchema = z.union([
  BrowserElementSchema,
  PullRequestContextSchema,
  ChatHistorySchema,
]);

/** Null for a kind this version of the app does not know. */
export function parseSharedWorkspaceAttachment(value: unknown): WorkspaceComposerAttachment | null {
  const parsed = SharedWorkspaceAttachmentSchema.safeParse(value);
  return parsed.success ? (parsed.data as WorkspaceComposerAttachment) : null;
}
