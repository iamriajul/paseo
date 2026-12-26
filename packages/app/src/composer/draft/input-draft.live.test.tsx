/** @vitest-environment jsdom */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftStore } from "@/stores/draft-store";
import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";
import { createWorkspaceFileAttachment } from "@/attachments/workspace-file";

const { asyncStorage } = vi.hoisted(() => ({
  asyncStorage: new Map<string, string>(),
}));

vi.hoisted(() => {
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
});

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => asyncStorage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      asyncStorage.set(key, value);
    },
    removeItem: async (key: string) => {
      asyncStorage.delete(key);
    },
  },
}));

const hostSync = vi.hoisted(() => ({
  enabled: false,
  upserts: [] as Array<{ namespace: string; key: string; record: { text?: string } }>,
  saved: null as null | { text: string; updatedAt: string },
  gate: null as null | Promise<void>,
}));

vi.mock("@/runtime/host-features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-features")>()),
  useHostFeature: () => hostSync.enabled,
}));

vi.mock("@/runtime/host-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/runtime/host-runtime")>();
  const client = {
    getUiState: async () => {
      await hostSync.gate;
      return { error: null, record: hostSync.saved };
    },
    upsertUiState: async (input: (typeof hostSync.upserts)[number]) => {
      hostSync.upserts.push(input);
      return { error: null, applied: true, record: input.record };
    },
    clearUiState: async () => ({ error: null, applied: true }),
    on: () => () => undefined,
  };
  return {
    ...actual,
    useHostRuntimeConnectionStatus: () => (hostSync.enabled ? "online" : "idle"),
    getHostRuntimeStore: () =>
      hostSync.enabled ? { getClient: () => client } : actual.getHostRuntimeStore(),
  };
});

vi.mock("@/attachments/service", () => ({
  garbageCollectAttachments: async () => undefined,
}));

vi.mock("@/hooks/use-agent-form-state", () => ({
  useAgentFormState: () => ({
    selectedServerId: "host-1",
    selectedProvider: "codex",
    setProviderFromUser: () => undefined,
    selectedMode: "auto",
    setModeFromUser: () => undefined,
    selectedModel: "",
    setModelFromUser: () => undefined,
    selectedThinkingOptionId: "",
    setThinkingOptionFromUser: () => undefined,
    workingDir: "/repo",
    providerDefinitions: [{ id: "codex", label: "Codex", modes: [{ id: "auto", label: "Auto" }] }],
    providerDefinitionMap: new Map(),
    agentDefinition: undefined,
    modeOptions: [{ id: "auto", label: "Auto" }],
    availableModels: [
      {
        provider: "codex",
        id: "gpt-5.4",
        label: "gpt-5.4",
        isDefault: true,
        defaultThinkingOptionId: "high",
        thinkingOptions: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
        ],
      },
    ],
    allProviderModels: new Map([
      [
        "codex",
        [
          {
            provider: "codex",
            id: "gpt-5.4",
            label: "gpt-5.4",
            isDefault: true,
            defaultThinkingOptionId: "high",
            thinkingOptions: [
              { id: "medium", label: "Medium" },
              { id: "high", label: "High", isDefault: true },
            ],
          },
        ],
      ],
    ]),
    modelSelectorProviders: [
      {
        id: "codex",
        label: "Codex",
        modelSelection: {
          kind: "models",
          rows: [
            {
              favoriteKey: "codex:gpt-5.4",
              provider: "codex",
              providerLabel: "Codex",
              modelId: "gpt-5.4",
              modelLabel: "gpt-5.4",
              isDefault: true,
            },
          ],
        },
      },
    ],
    isAllModelsLoading: false,
    isProviderModelsRefreshing: false,
    availableThinkingOptions: [
      { id: "medium", label: "Medium" },
      { id: "high", label: "High", isDefault: true },
    ],
    isModelLoading: false,
    modelError: null,
    refreshProviderModels: () => undefined,
    setProviderAndModelFromUser: () => undefined,
    workingDirIsEmpty: false,
    persistFormPreferences: async () => undefined,
  }),
}));

const mountedRoots = new Set<Root>();
function createTestRoot(container: HTMLElement): Root {
  const root = createRoot(container);
  mountedRoots.add(root);
  return root;
}

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
    mountedRoots.clear();
  });
});

type DraftRecordForTest = ReturnType<typeof useDraftStore.getState>["drafts"][string];

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  value: true,
  configurable: true,
});
const { useAgentInputDraft } = await import("./input-draft");

/** Types a few microtasks after the host's text reaches the store, so before React renders. */
function typeOnceHostTextLands(input: {
  draftKey: string;
  hostText: string;
  answerHost: () => void;
  type: () => string;
}): Promise<string> {
  return new Promise((resolve) => {
    const unsubscribe = useDraftStore.subscribe((state) => {
      if (state.getDraftInput(input.draftKey)?.text !== input.hostText) return;
      unsubscribe();
      void afterMicrotasks(20).then(() => resolve(input.type()));
    });
    input.answerHost();
  });
}

async function afterMicrotasks(count: number): Promise<void> {
  for (let hop = 0; hop < count; hop += 1) await Promise.resolve();
}

describe("useAgentInputDraft live contract", () => {
  beforeEach(() => {
    hostSync.enabled = false;
    hostSync.upserts = [];
    asyncStorage.clear();
    document.body.innerHTML = "<div id='root'></div>";
    globalThis.localStorage?.clear?.();

    useDraftStore.setState({
      drafts: {},
      createModalDraft: null,
      attachmentFocusRequestByDraftKey: {},
      textReplacementRequestByDraftKey: {},
    });
  });

  it("hydrates persisted text and attachments and returns draft-mode composer state for a caller-provided key", async () => {
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;
    const image: AttachmentMetadata = {
      id: "attachment-1",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "attachments/1",
      createdAt: 1,
      fileName: "image.png",
      byteSize: 128,
    };

    function getLatest(): ReturnType<typeof useAgentInputDraft> {
      if (!latest) {
        throw new Error("Expected hook result");
      }
      return latest;
    }

    function Probe({ draftKey }: { draftKey: string }) {
      latest = useAgentInputDraft({
        draftKey,
        composer: {
          initialServerId: "host-1",
          isVisible: true,
          lockedWorkingDir: "/repo",
        },
      });
      return null;
    }

    const queryClient = new QueryClient();
    const container = document.getElementById("root");
    if (!container) {
      throw new Error("Missing root container");
    }

    let root: Root | null = createTestRoot(container);
    await act(async () => {
      root!.render(
        <QueryClientProvider client={queryClient}>
          <Probe draftKey="draft:setup" />
        </QueryClientProvider>,
      );
    });

    expect(getLatest().composerState?.agentControls.selectedProvider).toBe("codex");
    expect(getLatest().composerState?.commandDraft).toEqual({
      status: "ready",
      config: {
        provider: "codex",
        cwd: "/repo",
        modeId: "auto",
        model: "gpt-5.4",
        thinkingOptionId: "high",
      },
    });

    const hydratedTextReplacement = getLatest().textReplacement;
    // The editor applies a retained caret to the hydrated text, so hydration announces itself.
    expect(hydratedTextReplacement.kind).toBe("hydrated");

    await act(async () => {
      getLatest().editText("hello world");
      getLatest().setAttachments([{ kind: "image", metadata: image }]);
    });

    expect(getLatest().textReplacement).toBe(hydratedTextReplacement);

    await act(async () => {
      getLatest().replaceText("replacement text");
    });

    expect(getLatest().textReplacement).not.toBe(hydratedTextReplacement);
    expect(getLatest().textReplacement.kind).toBe("replace");
    expect(getLatest().textReplacement.text).toBe("replacement text");

    await act(async () => {
      getLatest().editText("hello world");
    });

    await act(async () => {
      root!.unmount();
    });

    root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe draftKey="draft:setup" />
        </QueryClientProvider>,
      );
    });

    expect(getLatest().textSource.getSnapshot()).toBe("hello world");
    expect(getLatest().attachments).toEqual([{ kind: "image", metadata: image }]);
  });

  it("migrates legacy image drafts to image attachments on hydration", async () => {
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;
    const image: AttachmentMetadata = {
      id: "legacy-image",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "attachments/legacy-image",
      createdAt: 10,
      fileName: "legacy.png",
      byteSize: 512,
    };

    function getLatest(): ReturnType<typeof useAgentInputDraft> {
      if (!latest) {
        throw new Error("Expected hook result");
      }
      return latest;
    }

    useDraftStore.setState({
      drafts: {
        "draft:legacy": {
          input: {
            text: "legacy text",
            images: [image],
          },
          lifecycle: "active",
          updatedAt: Date.now(),
          version: 1,
        } as unknown as DraftRecordForTest,
      },
      createModalDraft: null,
    });

    function Probe() {
      latest = useAgentInputDraft({ draftKey: "draft:legacy" });
      return null;
    }

    const queryClient = new QueryClient();
    const container = document.getElementById("root");
    if (!container) {
      throw new Error("Missing root container");
    }

    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>,
      );
    });

    expect(getLatest().textSource.getSnapshot()).toBe("legacy text");
    expect(getLatest().attachments).toEqual([{ kind: "image", metadata: image }]);
    expect(useDraftStore.getState().drafts["draft:legacy"]?.input).toEqual({
      text: "legacy text",
      attachments: [{ kind: "image", metadata: image }],
    });
  });

  it("hydrates drafts saved by old builds with cwd", async () => {
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;
    const githubIssue: ComposerAttachment = {
      kind: "github_issue",
      item: {
        kind: "issue",
        number: 42,
        title: "Unify attachments",
        url: "https://github.com/paseo/paseo/issues/42",
        state: "open",
        body: "body",
        labels: ["composer"],
      },
    };

    function getLatest(): ReturnType<typeof useAgentInputDraft> {
      if (!latest) {
        throw new Error("Expected hook result");
      }
      return latest;
    }

    useDraftStore.setState({
      drafts: {
        "draft:new-shape": {
          input: {
            text: "new text",
            attachments: [githubIssue],
            cwd: "/persisted",
          },
          lifecycle: "active",
          updatedAt: Date.now(),
          version: 1,
        } as unknown as DraftRecordForTest,
      },
      createModalDraft: null,
    });

    function Probe() {
      latest = useAgentInputDraft({ draftKey: "draft:new-shape" });
      return null;
    }

    const queryClient = new QueryClient();
    const container = document.getElementById("root");
    if (!container) {
      throw new Error("Missing root container");
    }

    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>,
      );
    });

    expect(getLatest().textSource.getSnapshot()).toBe("new text");
    expect(getLatest().attachments).toEqual([githubIssue]);

    await act(async () => {
      root.unmount();
    });

    expect(useDraftStore.getState().drafts["draft:new-shape"]?.input).toEqual({
      text: "new text",
      attachments: [githubIssue],
      cwd: "/persisted",
    });
  });

  it("updates and persists attachments through setAttachments", async () => {
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;
    const image: AttachmentMetadata = {
      id: "next-image",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "attachments/next-image",
      createdAt: 11,
    };

    function getLatest(): ReturnType<typeof useAgentInputDraft> {
      if (!latest) {
        throw new Error("Expected hook result");
      }
      return latest;
    }

    let renders = 0;
    function Probe() {
      renders += 1;
      latest = useAgentInputDraft({ draftKey: "draft:attachments" });
      return null;
    }

    const queryClient = new QueryClient();
    const container = document.getElementById("root");
    if (!container) {
      throw new Error("Missing root container");
    }

    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>,
      );
    });

    await act(async () => {
      getLatest().editText("with attachment");
      getLatest().setAttachments([{ kind: "image", metadata: image }]);
    });

    expect(getLatest().attachments).toEqual([{ kind: "image", metadata: image }]);
    const readPersistedInput = () => useDraftStore.getState().drafts["draft:attachments"]?.input;
    await act(async () => {
      // Web text publication occurs after paint; attachments save immediately.
      await expect.poll(readPersistedInput).toEqual({
        text: "with attachment",
        attachments: [{ kind: "image", metadata: image }],
      });
    });
    const settledRenders = renders;
    const attached = getLatest().attachments;
    const source = getLatest().textSource;
    let textNotifications = 0;
    const unsubscribe = source.subscribe(() => {
      textNotifications += 1;
    });
    await act(async () => {
      getLatest().editText("with attachment\n");
      await expect.poll(source.getSnapshot).toBe("with attachment\n");
    });
    expect(renders).toBe(settledRenders);
    expect(getLatest().attachments).toBe(attached);
    expect(getLatest().textSource).toBe(source);
    expect(textNotifications).toBe(1);
    unsubscribe();
    await act(async () => {
      root.unmount();
    });
  });

  it("attaches to an unmounted legacy draft without losing its input", async () => {
    const image: AttachmentMetadata = {
      id: "legacy-image",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "attachments/legacy-image",
      createdAt: 10,
    };
    useDraftStore.setState({
      drafts: {
        "draft:legacy-workspace-file": {
          input: { text: "legacy text", images: [image] },
          lifecycle: "active",
          updatedAt: Date.now(),
          version: 1,
        } as unknown as DraftRecordForTest,
      },
    });

    await useDraftStore.getState().attachWorkspaceFile({
      draftKey: "draft:legacy-workspace-file",
      attachment: createWorkspaceFileAttachment({ path: "src/app.ts" }),
    });

    expect(useDraftStore.getState().getDraftInput("draft:legacy-workspace-file")).toEqual({
      text: "legacy text",
      attachments: [
        { kind: "image", metadata: image },
        createWorkspaceFileAttachment({ path: "src/app.ts" }),
      ],
    });
  });

  it("shows text another module put in the draft while the input is retained off screen", async () => {
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;
    function getLatest(): ReturnType<typeof useAgentInputDraft> {
      if (!latest) throw new Error("Expected hook result");
      return latest;
    }
    function Probe() {
      latest = useAgentInputDraft({ draftKey: "draft:replaced" });
      return null;
    }
    const container = document.getElementById("root");
    if (!container) throw new Error("Missing root container");
    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Probe />
        </QueryClientProvider>,
      );
    });
    const before = getLatest().textReplacement.key;

    await act(async () => {
      useDraftStore.getState().replaceDraftText({ draftKey: "draft:replaced", text: "from away" });
    });

    expect(getLatest().textReplacement).toMatchObject({ kind: "replace", text: "from away" });
    expect(getLatest().textReplacement.key).not.toBe(before);
    expect(getLatest().textSource.getSnapshot()).toBe("from away");
  });

  it("mirrors typed and replaced text to the host so another device can pick the draft up", async () => {
    hostSync.enabled = true;
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;

    function Probe() {
      latest = useAgentInputDraft({ draftKey: "agent:host-1:agent-7" });
      return null;
    }

    const container = document.getElementById("root");
    if (!container) {
      throw new Error("Missing root container");
    }
    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Probe />
        </QueryClientProvider>,
      );
    });

    await act(async () => {
      latest!.editText("typed on the laptop");
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(hostSync.upserts.at(-1)).toMatchObject({
      namespace: "composer",
      key: "agent:agent-7",
      record: { text: "typed on the laptop" },
    });

    await act(async () => {
      latest!.replaceText("replaced by dictation");
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(hostSync.upserts.at(-1)?.record.text).toBe("replaced by dictation");
  });

  it("keeps text typed while the host answers the draft hydration", async () => {
    hostSync.enabled = true;
    hostSync.saved = { text: "saved on the other laptop", updatedAt: "2020-01-01T00:00:00.000Z" };
    let answerHost!: () => void;
    hostSync.gate = new Promise<void>((resolve) => {
      answerHost = resolve;
    });
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;

    function Probe() {
      latest = useAgentInputDraft({ draftKey: "agent:host-1:agent-8" });
      return null;
    }

    const container = document.getElementById("root");
    if (!container) {
      throw new Error("Missing root container");
    }
    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Probe />
        </QueryClientProvider>,
      );
    });

    await act(async () => {
      latest!.editText("typed while the host answers");
      answerHost();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(latest!.textReplacement.text).not.toBe("saved on the other laptop");
    expect(useDraftStore.getState().getDraftInput("agent:host-1:agent-8")?.text).toBe(
      "typed while the host answers",
    );

    hostSync.enabled = false;
    hostSync.saved = null;
    hostSync.gate = null;
    await act(async () => {
      root.unmount();
    });
  });

  it("keeps every keystroke typed after the host answered but before the input applied the answer", async () => {
    hostSync.enabled = true;
    hostSync.saved = { text: "saved on the other laptop", updatedAt: "2020-01-01T00:00:00.000Z" };
    let answerHost!: () => void;
    hostSync.gate = new Promise<void>((resolve) => {
      answerHost = resolve;
    });
    const draftKey = "agent:host-1:agent-9";
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;

    function Probe() {
      latest = useAgentInputDraft({ draftKey });
      return null;
    }

    const container = document.getElementById("root");
    if (!container) {
      throw new Error("Missing root container");
    }
    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Probe />
        </QueryClientProvider>,
      );
    });
    expect(latest!.textReplacement.kind).toBe("initial");

    // Outside act, React renders on a scheduler task while the hydration and the keystroke
    // both run as microtasks, so the keystroke lands after the hydration published its
    // replacement and before the input applied it, as on a busy browser.
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: false,
      configurable: true,
    });
    try {
      const typedBeforeRender = await typeOnceHostTextLands({
        draftKey,
        hostText: "saved on the other laptop",
        answerHost,
        type: () => {
          const renderedKind = latest!.textReplacement.kind;
          latest!.editText("typed before the answer");
          latest!.editText("typed before the answer landed");
          return renderedKind;
        },
      });
      expect(typedBeforeRender).toBe("initial");
      await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
      Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
        value: true,
        configurable: true,
      });
    }

    expect(latest!.textReplacement.kind).toBe("hydrated");
    expect(latest!.textReplacement.text).toBe("typed before the answer landed");

    hostSync.enabled = false;
    hostSync.saved = null;
    hostSync.gate = null;
    await act(async () => {
      root.unmount();
    });
  });

  it("does not write to the host when a composer opens and sets the attachments it already has", async () => {
    hostSync.enabled = true;
    hostSync.saved = {
      text: "long prompt from the computer",
      updatedAt: "2030-01-01T00:00:00.000Z",
    };
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;

    function Probe() {
      latest = useAgentInputDraft({ draftKey: "agent:host-1:agent-10" });
      return null;
    }

    const container = document.getElementById("root");
    if (!container) throw new Error("Missing root container");
    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Probe />
        </QueryClientProvider>,
      );
      latest?.setAttachments([]);
      await new Promise((resolve) => setTimeout(resolve, 500));
    });

    expect(hostSync.upserts).toEqual([]);
    expect(latest!.textSource.getSnapshot()).toBe("long prompt from the computer");

    hostSync.saved = null;
    await act(async () => {
      root.unmount();
    });
  });

  it("clear resets text and attachments", async () => {
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;
    const image: AttachmentMetadata = {
      id: "clear-image",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "attachments/clear-image",
      createdAt: 12,
    };

    function getLatest(): ReturnType<typeof useAgentInputDraft> {
      if (!latest) {
        throw new Error("Expected hook result");
      }
      return latest;
    }

    function Probe() {
      latest = useAgentInputDraft({ draftKey: "draft:clear" });
      return null;
    }

    const queryClient = new QueryClient();
    const container = document.getElementById("root");
    if (!container) {
      throw new Error("Missing root container");
    }

    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>,
      );
    });

    await act(async () => {
      getLatest().editText("queued message");
      getLatest().setAttachments([{ kind: "image", metadata: image }]);
    });

    await act(async () => {
      getLatest().clear("sent");
    });

    expect(getLatest().textSource.getSnapshot()).toBe("");
    expect(getLatest().attachments).toEqual([]);
    expect(useDraftStore.getState().drafts["draft:clear"]?.input).toEqual({
      text: "",
      attachments: [],
    });
  });

  it("clears drafts with sent and abandoned lifecycle tombstones", async () => {
    let latest: ReturnType<typeof useAgentInputDraft> | null = null;
    const sentImage: AttachmentMetadata = {
      id: "attachment-sent",
      mimeType: "image/png",
      storageType: "web-indexeddb",
      storageKey: "attachments/sent",
      createdAt: 2,
    };

    function getLatest(): ReturnType<typeof useAgentInputDraft> {
      if (!latest) {
        throw new Error("Expected hook result");
      }
      return latest;
    }

    function Probe() {
      latest = useAgentInputDraft({ draftKey: "draft:lifecycle" });
      return null;
    }

    const queryClient = new QueryClient();
    const container = document.getElementById("root");
    if (!container) {
      throw new Error("Missing root container");
    }

    const root = createTestRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>,
      );
    });

    await act(async () => {
      getLatest().editText("queued message");
      getLatest().setAttachments([{ kind: "image", metadata: sentImage }]);
    });

    await act(async () => {
      getLatest().clear("sent");
    });

    expect(getLatest().textSource.getSnapshot()).toBe("");
    expect(getLatest().attachments).toEqual([]);
    expect(useDraftStore.getState().drafts["draft:lifecycle"]).toMatchObject({
      lifecycle: "sent",
      input: { text: "", attachments: [] },
    });

    await act(async () => {
      getLatest().editText("draft again");
    });

    await act(async () => {
      getLatest().clear("abandoned");
    });

    expect(useDraftStore.getState().drafts["draft:lifecycle"]).toMatchObject({
      lifecycle: "abandoned",
      input: { text: "", attachments: [] },
    });
  });
});
