import { describe, expect, it } from "vitest";
import { rewriteTextWithClient } from "./use-dictation-rewrite";

const failure = { code: "rewrite_failed", message: "boom" };

function clientAnswering(input: { text: string | null; error: typeof failure | null }) {
  return {
    polishDictationText: async () => ({
      requestId: "1",
      polishedText: input.text && `polished ${input.text}`,
      error: input.error,
    }),
    translateDictationText: async () => ({
      requestId: "1",
      translatedText: input.text && `translated ${input.text}`,
      error: input.error,
    }),
  };
}

describe("rewriteTextWithClient", () => {
  it("asks the host for the rewrite the user picked", async () => {
    const client = clientAnswering({ text: "hello", error: null });
    expect(await rewriteTextWithClient(client, "polish", "um hello")).toBe("polished hello");
    expect(await rewriteTextWithClient(client, "translate", "hola")).toBe("translated hello");
  });

  it("answers null when the host reports an error, throws, or is gone", async () => {
    const failing = clientAnswering({ text: null, error: failure });
    expect(await rewriteTextWithClient(failing, "translate", "hola")).toBeNull();
    const throwing = {
      ...failing,
      translateDictationText: async () => {
        throw new Error("disconnected");
      },
    };
    expect(await rewriteTextWithClient(throwing, "translate", "hola")).toBeNull();
    expect(await rewriteTextWithClient(null, "polish", "hola")).toBeNull();
  });
});
