import { useCallback, useRef, useState } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";

const DICTATION_REWRITE_TIMEOUT_MS = 30_000;

export type DictationRewriteKind = "polish" | "translate";

/** The rewritten text, or null when the host could not rewrite it. */
export async function rewriteTextWithClient(
  client: Pick<DaemonClient, "polishDictationText" | "translateDictationText"> | null,
  kind: DictationRewriteKind,
  text: string,
): Promise<string | null> {
  if (!client) return null;
  const options = { timeout: DICTATION_REWRITE_TIMEOUT_MS };
  try {
    if (kind === "polish") {
      const payload = await client.polishDictationText(text, options);
      return payload.error ? null : payload.polishedText || null;
    }
    const payload = await client.translateDictationText(text, options);
    return payload.error ? null : payload.translatedText || null;
  } catch {
    return null;
  }
}

export function useDictationRewrite(client: DaemonClient | null) {
  const [activeRewrite, setActiveRewrite] = useState<DictationRewriteKind | null>(null);
  const requestRef = useRef(0);

  const rewriteTranscript = useCallback(
    async (kind: DictationRewriteKind, text: string): Promise<string | null> => {
      requestRef.current += 1;
      const requestId = requestRef.current;
      setActiveRewrite(kind);
      const rewritten = await rewriteTextWithClient(client, kind, text);
      if (requestRef.current === requestId) setActiveRewrite(null);
      return rewritten;
    },
    [client],
  );

  return { activeRewrite, rewriteTranscript };
}
