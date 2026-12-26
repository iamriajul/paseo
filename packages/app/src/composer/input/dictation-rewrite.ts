import type { DictationRewriteKind } from "@/voice/use-dictation-rewrite";

export interface DictationRewriteContext {
  /** Stops the recording and resolves with what was said. */
  confirmDictation: () => Promise<string | null>;
  rewriteTranscript: (kind: DictationRewriteKind, text: string) => Promise<string | null>;
  onRewriteFailed: (kind: DictationRewriteKind) => void;
  handleDictationTranscript: (text: string, meta: { requestId: string }) => void;
  setAutoSend: (value: boolean) => void;
}

/** The result waits in the composer for the user to read. A failed rewrite leaves what they said. */
export function createRewriteRecordingHandler(
  kind: DictationRewriteKind,
  ctx: DictationRewriteContext,
) {
  return async () => {
    const transcript = await ctx.confirmDictation();
    if (!transcript) {
      return;
    }
    ctx.setAutoSend(false);
    const rewritten = await ctx.rewriteTranscript(kind, transcript);
    if (!rewritten) {
      ctx.onRewriteFailed(kind);
    }
    ctx.handleDictationTranscript(rewritten ?? transcript, {
      requestId: rewritten ? `dictation-${kind}` : `dictation-${kind}-fallback`,
    });
  };
}
