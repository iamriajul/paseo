import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname, "..");
const WEB_VIEW_IMPORT = /from "react-native-webview"/;

/** Imported only by a module that has its own GPUI variant, or never resolved by GPUI. */
const REPLACED_FURTHER_UP: Record<string, string> = {
  "file-panels/source/editor/native/host.tsx": "file-panels/source/editor/view.gpui.tsx",
  "desktop/browser/pane/index.android.tsx": "desktop/browser/pane/index.tsx",
};

function webViewModules(): string[] {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => file.endsWith(".tsx") && !file.includes(".test."))
    .filter((file) => WEB_VIEW_IMPORT.test(readFileSync(path.join(SRC, file), "utf8")));
}

describe("GPUI app", () => {
  it("replaces every module that renders a WebView, which GPUI cannot show", () => {
    const modules = webViewModules();
    expect(modules).toContain("components/office-preview.native.tsx");

    const missing = modules.filter((file) => {
      const replacement =
        REPLACED_FURTHER_UP[file] ?? file.replace(/(\.native)?\.tsx$/, ".gpui.tsx");
      return !existsSync(path.join(SRC, replacement));
    });
    expect(missing).toEqual([]);
  });
});
