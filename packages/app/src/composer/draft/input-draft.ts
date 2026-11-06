import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { UserComposerAttachment } from "@/attachments/types";
import type { TextReplacement } from "@/composer/types";
import type { DraftAgentControlsProps } from "@/composer/agent-controls";
import type { DraftCommandTarget } from "@/agent-commands";
import {
  useAgentFormState,
  type CreateAgentInitialValues,
  type UseAgentFormStateResult,
} from "@/hooks/use-agent-form-state";
import { useDraftProviderOptions } from "@/hooks/use-draft-provider-options";
import {
  buildDraftAgentControls,
  resolveDraftKey,
  type DraftKeyInput,
} from "@/composer/draft/input-draft-core";
import {
  buildDraftCommandTarget,
  resolveEffectiveComposerModeId,
  resolveEffectiveComposerModelId,
  resolveEffectiveComposerThinkingOptionId,
  type ProviderSelectionState,
} from "@/provider-selection/provider-selection";
import { findThinkingOptionReplacement } from "@/provider-selection/resolve-agent-form";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, useHostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import { useDraftStore, type DraftInput } from "@/stores/draft-store";
import {
  clearComposerOnHost,
  handleUiStateUpdatedForComposer,
  hydrateComposerFromHost,
  scheduleComposerHostUpsert,
} from "@/ui-state/composer-host-sync";
import { toWireComposerKey } from "@/ui-state/keys";
import { useShallow } from "zustand/shallow";
import type { ComposerTextSource } from "@/composer/text-source";
import { isWeb } from "@/constants/platform";

const NO_METADATA: Record<string, JsonValue> = {};

type AttachmentUpdater =
  | UserComposerAttachment[]
  | ((prev: UserComposerAttachment[]) => UserComposerAttachment[]);

interface AgentInputDraftComposerOptions {
  initialServerId: string | null;
  initialValues?: CreateAgentInitialValues;
  initialProviderOptions?: Record<string, unknown>;
  /** Which composer a plugin's `useComposer()` reports. */
  context?: "draft" | "new-workspace";
  isVisible?: boolean;
  lockedWorkingDir?: string;
}

interface UseAgentInputDraftInput {
  draftKey: DraftKeyInput;
  composer?: AgentInputDraftComposerOptions;
}

type DraftComposerState = UseAgentFormStateResult & {
  workingDir: string;
  effectiveModeId: string;
  effectiveModelId: string;
  effectiveThinkingOptionId: string;
  providerOptions: Record<string, unknown> | undefined;
  /** What plugins set on the agent this draft creates. */
  metadata: Record<string, JsonValue>;
  agentControls: DraftAgentControlsProps;
  commandDraft: DraftCommandTarget;
};

export interface AgentInputDraft {
  textSource: ComposerTextSource;
  editText: (text: string) => void;
  replaceText: (text: string) => void;
  textReplacement: TextReplacement;
  attachments: UserComposerAttachment[];
  setAttachments: (updater: AttachmentUpdater) => void;
  getRevision: () => number;
  clear: (lifecycle: "sent" | "abandoned") => void;
  isHydrated: boolean;
  attachmentFocusRequestId: number;
  composerState: DraftComposerState | null;
}

export function useAgentInputDraft(input: UseAgentInputDraftInput): AgentInputDraft {
  const composerOptions = input.composer ?? null;
  const workingDir = composerOptions?.lockedWorkingDir?.trim() || "";
  const formState = useAgentFormState({
    workingDir,
    serverId: composerOptions?.initialServerId ?? null,
    initialValues: composerOptions?.initialValues,
    isVisible: composerOptions?.isVisible ?? false,
    isCreateFlow: true,
  });
  const draftKey = useMemo(
    () =>
      resolveDraftKey({
        draftKey: input.draftKey,
        selectedServerId: formState.selectedServerId,
      }),
    [formState.selectedServerId, input.draftKey],
  );
  const attachments = useDraftStore(
    useShallow((state) =>
      state.drafts[draftKey]?.lifecycle === "active"
        ? (state.drafts[draftKey].input.attachments ?? [])
        : [],
    ),
  );
  const textSource = useMemo<ComposerTextSource>(
    () => ({
      getSnapshot: () => {
        const record = useDraftStore.getState().drafts[draftKey];
        return record?.lifecycle === "active" ? record.input.text : "";
      },
      subscribe: (listener) =>
        useDraftStore.subscribe((state, previous) => {
          if (
            state.drafts[draftKey]?.input.text !== previous.drafts[draftKey]?.input.text ||
            state.drafts[draftKey]?.lifecycle !== previous.drafts[draftKey]?.lifecycle
          )
            listener();
        }),
    }),
    [draftKey],
  );
  const hostServerId = useMemo(() => {
    // Prefer explicit composer server; fall back to parsing agent:/draft: keys.
    const fromComposer = composerOptions?.initialServerId?.trim();
    if (fromComposer) {
      return fromComposer;
    }
    const parts = draftKey.split(":");
    if ((parts[0] === "agent" || parts[0] === "draft") && parts[1]) {
      return parts[1];
    }
    return formState.selectedServerId?.trim() || null;
  }, [composerOptions?.initialServerId, draftKey, formState.selectedServerId]);
  const supportsUiState = useHostFeature(hostServerId, "uiState");
  const connectionStatus = useHostRuntimeConnectionStatus(hostServerId ?? "");
  const isHostOnline = connectionStatus === "online";
  const attachmentFocusRequestId = useDraftStore(
    (state) => state.attachmentFocusRequestByDraftKey[draftKey] ?? 0,
  );
  const [hydratedDraftKey, setHydratedDraftKey] = useState<string | null>(null);
  const isHydrated = hydratedDraftKey === draftKey;
  const textReplacementRevisionRef = useRef(0);
  // Set by any typing, so a host answer that arrives later does not overwrite it.
  const editedBeforeHostAnswerRef = useRef(false);
  // A hydrated replacement reaches the input on a later render, so keystrokes can land in
  // between. Until the input has applied it, every edit swaps its text for the user's.
  const hydratedReplacementPendingRef = useRef(false);
  const [textReplacement, setTextReplacement] = useState<TextReplacement>(() => ({
    kind: "initial",
    key: `${draftKey}:0`,
    text: textSource.getSnapshot(),
  }));

  // The input applies a replacement in its own effect, which runs before this one.
  useEffect(() => {
    hydratedReplacementPendingRef.current = false;
  }, [textReplacement]);

  const publishTextReplacement = useCallback(
    (kind: "hydrated" | "replace", nextText: string) => {
      textReplacementRevisionRef.current += 1;
      setTextReplacement({
        kind,
        key: `${draftKey}:${textReplacementRevisionRef.current}`,
        text: nextText,
      });
    },
    [draftKey],
  );

  // Fork composer-draft-sync: every user edit mirrors to the host, so the draft follows the
  // user to another device. Typing goes through editText/replaceText, not saveDraft, since
  // upstream isolated typing updates; remote records land through the store and never call
  // these, so a synced edit does not echo back.
  const syncDraftToHost = useCallback(
    (draft: { text: string; attachments: UserComposerAttachment[] }) => {
      if (!supportsUiState || !hostServerId) {
        return;
      }
      const client = getHostRuntimeStore().getClient(hostServerId);
      if (!client) {
        return;
      }
      if (!hasDraftContent(draft)) {
        void clearComposerOnHost({ client, clientDraftKey: draftKey });
        return;
      }
      scheduleComposerHostUpsert({
        client,
        clientDraftKey: draftKey,
        text: draft.text,
        attachments: draft.attachments,
      });
    },
    [draftKey, hostServerId, supportsUiState],
  );

  const syncTextToHost = useCallback(
    (nextText: string) => {
      const current = useDraftStore.getState().getDraftInput(draftKey);
      syncDraftToHost({ text: nextText, attachments: current?.attachments ?? [] });
    },
    [draftKey, syncDraftToHost],
  );

  const saveDraft = useCallback(
    (update: (draft: DraftInput) => DraftInput) => {
      const store = useDraftStore.getState();
      store.updateDraftInput({ draftKey, update });
      const next = store.getDraftInput(draftKey);
      syncDraftToHost(next ?? { text: "", attachments: [] });
    },
    [draftKey, syncDraftToHost],
  );

  // Text another module put in the draft (a plugin writing to a composer that is not on screen)
  // reaches the input the way a rewind restore does.
  const replacementRequest = useDraftStore(
    (state) => state.textReplacementRequestByDraftKey[draftKey] ?? 0,
  );
  const shownReplacementRequestRef = useRef({ draftKey, request: replacementRequest });
  useEffect(() => {
    const shown = shownReplacementRequestRef.current;
    if (shown.draftKey === draftKey && shown.request === replacementRequest) return;
    shownReplacementRequestRef.current = { draftKey, request: replacementRequest };
    publishTextReplacement("replace", textSource.getSnapshot());
  }, [draftKey, publishTextReplacement, replacementRequest, textSource]);

  const editText = useCallback(
    (nextText: string) => {
      editedBeforeHostAnswerRef.current = true;
      if (hydratedReplacementPendingRef.current) {
        // A fresh key, because React may have committed the replacement and not yet run the
        // input's apply effect; that effect then writes the saved text, and this puts the
        // user's back.
        textReplacementRevisionRef.current += 1;
        const key = `${draftKey}:${textReplacementRevisionRef.current}`;
        setTextReplacement((current) =>
          current.kind === "hydrated" ? { kind: "hydrated", key, text: nextText } : current,
        );
      }
      if (isWeb) {
        useDraftStore.getState().stageDraftText({ draftKey, text: nextText });
      } else {
        useDraftStore.getState().editDraftText({ draftKey, text: nextText });
      }
      syncTextToHost(nextText);
    },
    [draftKey, syncTextToHost],
  );

  const replaceText = useCallback(
    (nextText: string) => {
      editedBeforeHostAnswerRef.current = true;
      hydratedReplacementPendingRef.current = false;
      useDraftStore.getState().editDraftText({ draftKey, text: nextText });
      publishTextReplacement("replace", nextText);
      syncTextToHost(nextText);
    },
    [draftKey, publishTextReplacement, syncTextToHost],
  );

  const setAttachments = useCallback(
    (updater: AttachmentUpdater) => {
      saveDraft((current) => ({
        ...current,
        attachments: typeof updater === "function" ? updater(current.attachments) : updater,
      }));
    },
    [saveDraft],
  );

  const metadata = useDraftStore((state) => state.metadataByDraftKey[draftKey] ?? NO_METADATA);
  const setMetadata = useCallback(
    (patch: Record<string, JsonValue>) =>
      useDraftStore.getState().patchDraftMetadata({ draftKey, patch }),
    [draftKey],
  );

  const getRevision = useCallback(
    () => useDraftStore.getState().getDraftRevision(draftKey),
    [draftKey],
  );

  const clear = useCallback(
    (lifecycle: "sent" | "abandoned") => {
      useDraftStore.getState().clearDraftInput({ draftKey, lifecycle });
      if (lifecycle === "sent") useDraftStore.getState().clearDraftMetadata({ draftKey });
      if (supportsUiState && hostServerId) {
        const client = getHostRuntimeStore().getClient(hostServerId);
        if (client) {
          void clearComposerOnHost({ client, clientDraftKey: draftKey });
        }
      }
    },
    [draftKey, hostServerId, supportsUiState],
  );

  useEffect(() => {
    const flush = () => useDraftStore.getState().flushDraftText(draftKey);
    const flushWhenHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const canListenForPageHide =
      isWeb && typeof window !== "undefined" && typeof window.addEventListener === "function";
    if (isWeb && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", flushWhenHidden);
    }
    if (canListenForPageHide) {
      window.addEventListener("pagehide", flush);
    }
    return () => {
      if (isWeb && typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", flushWhenHidden);
      }
      if (canListenForPageHide) {
        window.removeEventListener("pagehide", flush);
      }
      flush();
    };
  }, [draftKey]);

  useEffect(() => {
    let cancelled = false;
    editedBeforeHostAnswerRef.current = false;
    void (async () => {
      await useDraftStore.getState().hydrateDraftInput({ draftKey });
      if (supportsUiState && isHostOnline && hostServerId && toWireComposerKey(draftKey)) {
        const client = getHostRuntimeStore().getClient(hostServerId);
        if (client) {
          try {
            await hydrateComposerFromHost({
              client,
              clientDraftKey: draftKey,
              shouldApply: () => !editedBeforeHostAnswerRef.current,
            });
          } catch (error) {
            console.warn("[ui-state] composer hydrate failed", error);
          }
        }
      }
      if (!cancelled) {
        // Typed text already belongs to the input; replacing it with the store's text would drop it.
        if (!editedBeforeHostAnswerRef.current) {
          const hydratedText = useDraftStore.getState().getDraftInput(draftKey)?.text ?? "";
          hydratedReplacementPendingRef.current = true;
          publishTextReplacement("hydrated", hydratedText);
        }
        setHydratedDraftKey(draftKey);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [draftKey, hostServerId, isHostOnline, supportsUiState, publishTextReplacement]);

  useEffect(() => {
    if (!supportsUiState || !isHostOnline || !hostServerId) {
      return;
    }
    const client = getHostRuntimeStore().getClient(hostServerId);
    if (!client) {
      return;
    }
    const wireKey = toWireComposerKey(draftKey);
    if (!wireKey) {
      return;
    }
    return client.on("ui_state.updated", (message) => {
      const before = useDraftStore.getState().getDraftInput(draftKey)?.text ?? "";
      handleUiStateUpdatedForComposer({
        message,
        resolveClientDraftKeys: (key) => (key === wireKey ? [draftKey] : []),
      });
      // The input owns its text since upstream isolated typing, so a store write alone never
      // reaches the screen. Publish the accepted remote text the way hydration does.
      const after = useDraftStore.getState().getDraftInput(draftKey)?.text ?? "";
      if (after !== before) {
        textPublication.cancel();
        publishTextReplacement("replace", after);
      }
    });
  }, [
    draftKey,
    hostServerId,
    isHostOnline,
    publishTextReplacement,
    supportsUiState,
    textPublication,
  ]);

  const providerSelection = useMemo<ProviderSelectionState>(
    () => ({
      provider: formState.selectedProvider,
      modelId: formState.selectedModel,
      modeId: formState.selectedMode,
      thinkingOptionId: formState.selectedThinkingOptionId,
      availableModels: formState.availableModels,
      modeOptions: formState.modeOptions,
    }),
    [
      formState.availableModels,
      formState.modeOptions,
      formState.selectedMode,
      formState.selectedModel,
      formState.selectedProvider,
      formState.selectedThinkingOptionId,
    ],
  );

  const effectiveModeId = useMemo(
    () => resolveEffectiveComposerModeId(providerSelection, formState.isModelLoading),
    [formState.isModelLoading, providerSelection],
  );

  const effectiveModelId = useMemo(
    () => resolveEffectiveComposerModelId(providerSelection),
    [providerSelection],
  );

  const effectiveThinkingOptionId = useMemo(
    () => resolveEffectiveComposerThinkingOptionId(providerSelection, effectiveModelId),
    [effectiveModelId, providerSelection],
  );

  const {
    optionControls: draftOptionControls,
    options: draftOptions,
    shownOptions: draftShownOptions,
    setOption: setDraftOption,
    retainLegacyUltracode,
    applyProfile: applyProfileOptions,
  } = useDraftProviderOptions({
    serverId: formState.selectedServerId,
    provider: formState.selectedProvider,
    getProvider: formState.getSelectedProvider,
    cwd: workingDir,
    modeId: formState.selectedMode,
    modelId: effectiveModelId,
    thinkingOptionId: effectiveThinkingOptionId,
    initialOptions: composerOptions?.initialProviderOptions,
  });

  const applyDraftAgentProfile = useCallback(
    (profile: Parameters<typeof formState.applyProfileFromUser>[0]) => {
      formState.applyProfileFromUser(profile);
      applyProfileOptions({ provider: profile.provider, options: profile.options });
    },
    [applyProfileOptions, formState],
  );
  const setDraftThinking = useCallback(
    (thinkingOptionId: string) =>
      formState.setThinkingOptionFromUser(thinkingOptionId, retainLegacyUltracode()),
    [formState, retainLegacyUltracode],
  );

  const commandDraft = useMemo(
    () =>
      buildDraftCommandTarget({
        selection: providerSelection,
        cwd: workingDir,
        effectiveModelId,
        effectiveThinkingOptionId,
        providerOptions: draftOptions,
      }),
    [effectiveModelId, effectiveThinkingOptionId, draftOptions, providerSelection, workingDir],
  );

  const composerState = useMemo<DraftComposerState | null>(() => {
    if (!composerOptions) {
      return null;
    }

    // COMPAT(claudeUltracodePreference): added in v0.17.0, remove after 2027-05-18.
    const draftForm = {
      ...formState,
      selectedThinkingOptionId:
        findThinkingOptionReplacement(
          formState.availableThinkingOptions,
          formState.selectedThinkingOptionId,
        ) ?? formState.selectedThinkingOptionId,
      setThinkingOptionFromUser: setDraftThinking,
    };
    return {
      ...draftForm,
      workingDir,
      effectiveModeId,
      effectiveModelId,
      effectiveThinkingOptionId,
      providerOptions: draftOptions,
      metadata,
      agentControls: buildDraftAgentControls({
        formState: draftForm,
        effectiveModelId,
        optionControls: draftOptionControls,
        options: draftShownOptions,
        onSetOption: setDraftOption,
        onApplyAgentProfile: applyDraftAgentProfile,
        context: composerOptions.context ?? "draft",
        metadata,
        onSetMetadata: setMetadata,
      }),
      commandDraft,
    };
  }, [
    commandDraft,
    composerOptions,
    effectiveModeId,
    effectiveModelId,
    effectiveThinkingOptionId,
    draftOptionControls,
    draftOptions,
    draftShownOptions,
    setDraftOption,
    setDraftThinking,
    applyDraftAgentProfile,
    formState,
    metadata,
    setMetadata,
    workingDir,
  ]);

  return {
    textSource,
    editText,
    replaceText,
    textReplacement,
    attachments,
    setAttachments,
    getRevision,
    clear,
    isHydrated,
    attachmentFocusRequestId,
    composerState,
  };
}

export const __private__ = {
  resolveDraftKey,
  resolveEffectiveComposerModeId,
  resolveEffectiveComposerModelId,
  resolveEffectiveComposerThinkingOptionId,
  buildDraftCommandTarget,
  buildDraftAgentControls,
};
