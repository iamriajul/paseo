import { describe, expect, it, vi } from "vitest";
import { createRewriteRecordingHandler, type DictationRewriteContext } from "./dictation-rewrite";

function openRecording(overrides: Partial<DictationRewriteContext>) {
  const composer: string[] = [];
  const ctx = {
    confirmDictation: async () => "um hola",
    rewriteTranscript: vi.fn(async () => "Hello"),
    onRewriteFailed: vi.fn(),
    handleDictationTranscript: (text: string) => composer.push(text),
    setAutoSend: vi.fn(),
    ...overrides,
  };
  return { composer, ctx };
}

describe("createRewriteRecordingHandler", () => {
  it("puts the translation in the composer and leaves sending to the user", async () => {
    const { composer, ctx } = openRecording({});
    await createRewriteRecordingHandler("translate", ctx)();
    expect(ctx.rewriteTranscript).toHaveBeenCalledWith("translate", "um hola");
    expect(composer).toEqual(["Hello"]);
    expect(ctx.setAutoSend).toHaveBeenCalledWith(false);
    expect(ctx.onRewriteFailed).not.toHaveBeenCalled();
  });

  it("puts what the user said in the composer and says so when the rewrite fails", async () => {
    const { composer, ctx } = openRecording({ rewriteTranscript: async () => null });
    await createRewriteRecordingHandler("translate", ctx)();
    expect(composer).toEqual(["um hola"]);
    expect(ctx.onRewriteFailed).toHaveBeenCalledWith("translate");
  });

  it("does nothing when nothing was said", async () => {
    const { composer, ctx } = openRecording({ confirmDictation: async () => null });
    await createRewriteRecordingHandler("polish", ctx)();
    expect(ctx.rewriteTranscript).not.toHaveBeenCalled();
    expect(composer).toEqual([]);
  });
});
