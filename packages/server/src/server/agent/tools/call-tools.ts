// call-tools.ts — lets an agent ring the user through the daemon's phone calls.
import { z } from "zod";
import { ensureValidJson } from "../../json-utils.js";
import { PhoneCallRefusedError, type PhoneCalls } from "../../phone-calls/index.js";
import type { BuiltInToolName } from "./tool-metadata.js";
import { PaseoToolInputError, type PaseoToolConfig, type PaseoToolResult } from "./types.js";

const text = (limit: number) => z.string().trim().min(1).max(limit);

const inputSchema = {
  title: text(120).describe("What the call is about, in a few plain words."),
  background: text(12_000).describe(
    "Everything the voice needs, in plain words: what you work on, what happened, why it matters now, the facts behind each option, and answers to what the user may ask. The voice sees nothing else.",
  ),
  questions: z
    .array(
      z.object({
        question: text(1000),
        options: z
          .array(z.object({ label: text(200), detail: text(1000).optional() }))
          .max(6)
          .optional(),
        recommendation: text(1000).optional().describe("The option you would take, and why."),
      }),
    )
    .max(8)
    .describe("The decisions you need, most important first. Empty only to pass on urgent news."),
};
const InputSchema = z.object(inputSchema);

export interface CallToolsOptions {
  registerTool: (
    name: BuiltInToolName,
    config: PaseoToolConfig,
    handler: (input: z.infer<typeof InputSchema>) => Promise<PaseoToolResult>,
  ) => void;
  phoneCalls: Pick<PhoneCalls, "requestCall"> | null | undefined;
  callerAgentId: string | undefined;
}

/**
 * Registers `call_user`. It is offered also while calls are off, and then says why it refuses: an
 * agent that is already running would not see a tool that appears later.
 */
export function registerCallTools({
  registerTool,
  phoneCalls,
  callerAgentId,
}: CallToolsOptions): void {
  if (!phoneCalls || !callerAgentId) return;
  registerTool(
    "call_user",
    {
      title: "Call the user",
      description:
        "Ring the user's phone. A voice assistant talks them through your questions. Use it only when you cannot go on without a decision of theirs, it matters, and it cannot wait until they next open Paseo. Returns a call id at once; end your turn or go on with other work, and the outcome, decisions and transcript arrive as a message. The user chooses who may call and when, so it can be refused: then ask in your reply.",
      inputSchema,
      outputSchema: { callId: z.string() },
    },
    async (input) => {
      try {
        const callId = await phoneCalls.requestCall(callerAgentId, input);
        return {
          content: [
            {
              type: "text",
              text: `Calling the user (call ${callId}). The outcome arrives as a message when the call is over. Do not wait for it or call again.`,
            },
          ],
          structuredContent: ensureValidJson({ callId }),
        };
      } catch (error) {
        if (error instanceof PhoneCallRefusedError) throw new PaseoToolInputError(error.message);
        throw error;
      }
    },
  );
}
