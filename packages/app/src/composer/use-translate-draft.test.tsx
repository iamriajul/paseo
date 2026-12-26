/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ToastApi, ToastShowOptions } from "@/components/toast-host";
import type { ComposerTextSource } from "@/composer/text-source";
import { ToastApiProvider } from "@/contexts/toast-api-context";

vi.mock("@/components/ui/action-undo-toast", () => ({ ActionUndoToast: () => null }));
vi.mock("@/components/ui/loading-spinner", () => ({ LoadingSpinner: () => null }));

const { useTranslateDraft } = await import("./use-translate-draft");

/** Publishes at once, as the native composer does. The web one publishes after the next paint. */
function createDraft(initial: string) {
  let text = initial;
  const listeners = new Set<() => void>();
  const source: ComposerTextSource = {
    getSnapshot: () => text,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const edit = (next: string) => {
    text = next;
    for (const listener of listeners) listener();
  };
  return { source, edit };
}

function createToasts() {
  const shown = new Set<string>();
  const api: ToastApi = {
    show: (_content, options?: ToastShowOptions) => {
      const id = options?.testID ?? "";
      shown.add(id);
      return () => shown.delete(id);
    },
    copied: () => undefined,
    error: () => undefined,
  };
  return { api, shown };
}

describe("useTranslateDraft", () => {
  it("takes Undo away once the user edits the translation", async () => {
    const draft = createDraft("hola");
    const toasts = createToasts();
    const client = {
      translateDictationText: async () => ({ translatedText: "hello", error: null }),
    };
    const { result } = renderHook(
      () =>
        useTranslateDraft({
          client: client as never,
          translateTo: { code: "en", name: "English" },
          textSource: draft.source,
          replaceText: draft.edit,
        }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <ToastApiProvider api={toasts.api}>{children}</ToastApiProvider>
        ),
      },
    );

    await act(async () => result.current?.());
    expect(draft.source.getSnapshot()).toBe("hello");
    expect([...toasts.shown]).toEqual(["composer-translated"]);

    act(() => draft.edit("hello there"));
    expect([...toasts.shown]).toEqual([]);
  });
});
