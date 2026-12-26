import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import type { DictationRewrites } from "@/voice/dictation-rewrites";
import { DictationOverlay } from "./dictation-controls";

// Load translations so controls expose their real accessible names.
void testI18n;

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

function mountOverlay(props: Partial<React.ComponentProps<typeof DictationOverlay>> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <DictationOverlay
        volume={0.2}
        duration={3}
        isRecording
        isProcessing={false}
        status="recording"
        onCancel={vi.fn()}
        onAccept={vi.fn()}
        onAcceptAndSend={vi.fn()}
        {...props}
      />,
    ),
  );
  mounted.push({ root, container });
  return within(container);
}

const BOTH: DictationRewrites = { polish: true, translateTo: { code: "en", name: "English" } };

describe("DictationOverlay rewrites", () => {
  it("polishes or translates into the named language", () => {
    const onPolish = vi.fn();
    const onTranslate = vi.fn();
    const view = mountOverlay({ onPolish, onTranslate, rewrites: BOTH });

    act(() => view.getByRole("button", { name: "Polish transcription with AI" }).click());
    expect(onPolish).toHaveBeenCalledTimes(1);

    const translate = view.getByRole("button", { name: "Translate to English" });
    expect(translate.textContent).toBe("EN");
    act(() => translate.click());
    expect(onTranslate).toHaveBeenCalledTimes(1);
  });

  it("offers neither when the host has no model to run them", () => {
    const view = mountOverlay({
      onPolish: vi.fn(),
      onTranslate: vi.fn(),
      rewrites: { polish: false, translateTo: null },
    });
    expect(view.queryByTestId("dictation-polish")).toBeNull();
    expect(view.queryByTestId("dictation-translate")).toBeNull();
  });

  it("stays up and says what it is doing after the recording stopped", () => {
    const stopped = { isRecording: false, status: "idle" as const, rewrites: BOTH };
    const polishing = mountOverlay({ ...stopped, activeRewrite: "polish" });
    expect(polishing.getByText("Polishing transcription…")).toBeTruthy();
    const translating = mountOverlay({ ...stopped, activeRewrite: "translate" });
    expect(translating.getByText("Translating to English…")).toBeTruthy();
    expect(translating.queryByTestId("dictation-translate")).toBeNull();
  });

  it("goes away once nothing is left to do", () => {
    const view = mountOverlay({ isRecording: false, status: "idle", rewrites: BOTH });
    expect(view.queryByRole("button")).toBeNull();
  });
});
