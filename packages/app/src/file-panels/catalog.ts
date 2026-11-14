import type { PluginFilePanelContribution, InstalledPlugin } from "@/plugins/types";
import { MEDIA_EXTENSIONS } from "./media/formats";
import type { FilePanelCandidate } from "./resolve";

const renderingPanels = [
  {
    id: "builtin:markdown",
    builtin: true,
    files: { extensions: ["md", "markdown"] },
    fileKind: "text",
  },
  {
    id: "builtin:html",
    builtin: true,
    files: { extensions: ["html", "htm"] },
    fileKind: "text",
  },
  {
    id: "builtin:image",
    builtin: true,
    files: { extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif"] },
    fileKind: "image",
  },
  {
    id: "builtin:pdf",
    builtin: true,
    fallback: true,
    files: { extensions: ["pdf"] },
    fileKind: "binary",
  },
  {
    id: "builtin:media",
    builtin: true,
    fallback: true,
    files: { extensions: MEDIA_EXTENSIONS },
    fileKind: "binary",
  },
  {
    id: "builtin:office",
    builtin: true,
    fallback: true,
    // Kept in step with OFFICE_PREVIEW_FORMATS in packages/app/src/file-explorer/office.ts.
    files: {
      extensions: [
        "docx",
        "docm",
        "dotx",
        "dotm",
        "xlsx",
        "xlsm",
        "xltx",
        "xltm",
        "pptx",
        "pptm",
        "potx",
        "potm",
      ],
    },
    fileKind: "binary",
  },
  {
    id: "builtin:log",
    builtin: true,
    fallback: true,
    files: { extensions: ["log"] },
    fileKind: "text",
  },
  {
    id: "builtin:table",
    builtin: true,
    fallback: true,
    files: { extensions: ["csv", "tsv", "tab"] },
    fileKind: "text",
  },
  {
    id: "builtin:json",
    builtin: true,
    fallback: true,
    files: { extensions: ["json", "jsonc", "jsonl", "ndjson"] },
    fileKind: "text",
  },
] as const satisfies readonly FilePanelCandidate[];

/**
 * Paseo's editor, the floor for text files: every text file no other built-in claims has it, so a
 * text file always opens with some panel. A built-in that claims a file owns its source view.
 */
export const sourceFilePanel = {
  id: "builtin:source",
  builtin: true,
  files: "all",
  fileKind: "text",
} as const satisfies FilePanelCandidate;

export type RenderingFilePanel = (typeof renderingPanels)[number];
export type SourceFilePanel = typeof sourceFilePanel;

/**
 * Every panel a host offers, in resolver order: the built-ins that render a file, then plugin
 * panels, then Source. Source is last so a plugin panel is the default over it.
 */
export function filePanelCatalog<Plugin extends FilePanelCandidate>(
  pluginPanels: readonly Plugin[],
): readonly (RenderingFilePanel | Plugin | SourceFilePanel)[] {
  return [...renderingPanels, ...pluginPanels, sourceFilePanel];
}

export interface PluginFilePanel {
  id: string;
  builtin: false;
  files: PluginFilePanelContribution["files"];
  plugin: InstalledPlugin;
  contribution: PluginFilePanelContribution;
}
export type FilePanel = RenderingFilePanel | PluginFilePanel | SourceFilePanel;

export function hostFilePanels(plugins: readonly InstalledPlugin[]): readonly FilePanel[] {
  return filePanelCatalog<PluginFilePanel>(
    plugins.flatMap((plugin) =>
      plugin.filePanels.map((contribution) => ({
        id: `plugin:${plugin.id}/${contribution.id}`,
        builtin: false,
        files: contribution.files,
        plugin,
        contribution,
      })),
    ),
  );
}
