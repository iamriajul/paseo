import { useWorkspace, useFileUrl } from "@getpaseo/plugin/client";
import type { BuiltinFilePanelProps } from "./panels";
import { useCallback, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { OfficePreview } from "@/components/office-preview";
import { PdfPreview } from "@/components/pdf-preview";
import { officePreviewKind } from "@/file-explorer/office";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import { useSessionStore } from "@/stores/session-store";
import { FileHtmlPreview } from "./html-preview";
import { FilePanelLoading } from "./loading";
import { FileMarkdownPreview } from "./markdown-preview";
import { isJsonLinesPath } from "./json/model";
import { LogPanel } from "./log/panel";
import { JsonTreeView } from "./json/view";
import { tableDelimiter } from "./table/parse";
import { TableView } from "./table/view";
import { MediaPanel } from "./media/panel";
import { TextFilePanel, type TextFilePreviewProps } from "./source/panel";
import type { RenderingFilePanel, SourceFilePanel } from "./catalog";

/** Source: the text file panel with no Preview, for text files no other built-in panel claims. */
function SourcePanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} />;
}

/** Markdown: the text file panel with the rendered document as its Preview. */
function MarkdownPanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={MarkdownPreview} />;
}

/** HTML: the text file panel with the sandboxed page as its Preview. */
function HtmlPanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={HtmlPreview} />;
}

/** Table: the text file panel with CSV and TSV rows as a table for its Preview. */
function TablePanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={TablePreview} />;
}

/** JSON: the text file panel with a foldable tree for its Preview. */
function JsonPanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={JsonPreview} />;
}

function TablePreview({ text, params }: TextFilePreviewProps) {
  return (
    <View style={styles.container}>
      <TableView text={text} delimiter={tableDelimiter(params.path) ?? ","} />
    </View>
  );
}

function JsonPreview({ text, params }: TextFilePreviewProps) {
  return (
    <View style={styles.container}>
      <JsonTreeView text={text} jsonLines={isJsonLinesPath(params.path)} />
    </View>
  );
}

/** Shows Loading until the rendered Markdown has laid out once; later edits keep the content. */
function MarkdownPreview({ text, params, workspaceId, host }: TextFilePreviewProps) {
  const client = useSessionStore((state) => state.sessions[host.id]?.client ?? null);
  const workspaceRoot = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const [rendered, setRendered] = useState(false);
  const handleLayout = useCallback(() => setRendered(true), []);
  return (
    <View style={styles.container}>
      <ScrollView style={styles.container} showsVerticalScrollIndicator>
        <View onLayout={handleLayout}>
          <FileMarkdownPreview
            source={text}
            filePath={params.path}
            workspaceRoot={workspaceRoot ?? ""}
            client={client}
            serverId={host.id}
          />
        </View>
      </ScrollView>
      {rendered ? null : <FilePanelLoading />}
    </View>
  );
}

/** The page owns its scrolling, so there is no ScrollView around it. */
function HtmlPreview({ text }: TextFilePreviewProps) {
  return (
    <View style={styles.container}>
      <FileHtmlPreview html={text} testID="file-html-preview" />
    </View>
  );
}

function ImagePanel({ file }: BuiltinFilePanelProps) {
  const url = useFileUrl(file);
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") return <FilePanelError message={url.error.message} />;
  return <ZoomableImage uri={url.url} testID="image-file-preview" />;
}

function PdfPanel({ file, params }: BuiltinFilePanelProps) {
  const url = useFileUrl(file);
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") return <FilePanelError message={url.error.message} />;
  return <PdfPreview uri={url.url} label={fileLabel(params.path)} />;
}

function OfficePanel({ file, params }: BuiltinFilePanelProps) {
  const url = useFileUrl(file);
  const kind = officePreviewKind({ path: params.path });
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") return <FilePanelError message={url.error.message} />;
  if (!kind) return <FilePanelError message={params.path} />;
  return <OfficePreview uri={url.url} kind={kind} label={fileLabel(params.path)} />;
}

function fileLabel(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function FilePanelError({ message }: { message: string }) {
  return (
    <View style={styles.centerState}>
      <Text style={styles.errorText}>{message}</Text>
    </View>
  );
}

const components = {
  "builtin:markdown": MarkdownPanel,
  "builtin:html": HtmlPanel,
  "builtin:log": LogPanel,
  "builtin:table": TablePanel,
  "builtin:json": JsonPanel,
  "builtin:image": ImagePanel,
  "builtin:pdf": PdfPanel,
  "builtin:media": MediaPanel,
  "builtin:office": OfficePanel,
  "builtin:source": SourcePanel,
};

/** Panels that head the file tab with their own toolbar; the tab heads every other panel. */
const PANELS_WITH_TOOLBAR: ReadonlySet<string> = new Set([
  "builtin:markdown",
  "builtin:html",
  "builtin:table",
  "builtin:json",
  "builtin:log",
  "builtin:source",
]);

export function ownsFileTabToolbar(panel: { id: string; builtin: boolean }): boolean {
  return panel.builtin && PANELS_WITH_TOOLBAR.has(panel.id);
}

export function BuiltinFilePanelView({
  panel,
  ...props
}: BuiltinFilePanelProps & { panel: RenderingFilePanel | SourceFilePanel }) {
  const Component = components[panel.id];
  return <Component {...props} />;
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
