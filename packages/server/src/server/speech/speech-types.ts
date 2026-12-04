import { z } from "zod";

export const SpeechProviderIdSchema = z.enum(["openai", "local"]);
export type SpeechProviderId = z.infer<typeof SpeechProviderIdSchema>;

export const SpeechSttProviderIdSchema = z.enum(["openai", "local", "cliproxyapi"]);
export type SpeechSttProviderId = z.infer<typeof SpeechSttProviderIdSchema>;

export const RequestedSpeechProviderSchema = z.object({
  provider: SpeechProviderIdSchema,
  explicit: z.boolean(),
  enabled: z.boolean().optional(),
});
export type RequestedSpeechProvider = z.infer<typeof RequestedSpeechProviderSchema>;

export const RequestedSpeechSttProviderSchema = z.object({
  provider: SpeechSttProviderIdSchema,
  explicit: z.boolean(),
  enabled: z.boolean().optional(),
});
export type RequestedSpeechSttProvider = z.infer<typeof RequestedSpeechSttProviderSchema>;

export interface RequestedSpeechProviders {
  dictationStt: RequestedSpeechSttProvider;
  voiceTurnDetection: RequestedSpeechProvider;
  voiceStt: RequestedSpeechSttProvider;
  voiceTts: RequestedSpeechProvider;
}
