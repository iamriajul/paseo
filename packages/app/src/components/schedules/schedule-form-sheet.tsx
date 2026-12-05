import { useTranslation } from "react-i18next";
import { isTimerPresetId } from "@/schedules/schedule-cadence-options";
import equal from "fast-deep-equal";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import Brain from "lucide-react-native/icons/brain";
import Folder from "lucide-react-native/icons/folder";
import GitBranch from "lucide-react-native/icons/git-branch";
import { StyleSheet } from "react-native-unistyles";
import type { AgentProvider } from "@getpaseo/protocol/agent-types";
import type { ScheduleCadence, ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { useStoreWithEqualityFn } from "zustand/traditional";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { ComboboxItem } from "@/components/ui/combobox";
import { Button } from "@/components/ui/button";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { HostStatusIcon } from "@/hosts/host-status-icon";
import { createControlGeometry, type ControlSize } from "@/components/ui/control-geometry";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { useProviderIcon } from "@/components/provider-icons";
import { CadenceEditor } from "@/components/schedules/cadence-editor";
import {
  SelectField,
  SelectFieldTrigger,
  type SelectFieldDisplay,
  type SelectFieldOption,
  type SelectFieldRenderOptionInput,
} from "@/components/ui/select-field";
import { formatThinkingOptionLabel } from "@/agent-controls/labels";
import {
  mergeProviderPreferences,
  useFormPreferences,
  type FormPreferences,
} from "@/hooks/use-form-preferences";
import { useScheduleMutations } from "@/hooks/use-schedule-mutations";
import { useAggregatedAgents } from "@/hooks/use-aggregated-agents";
import { useProjects } from "@/hooks/use-projects";
import { useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { buildScheduleProjectTargets } from "@/schedules/schedule-project-targets";
import { useScheduleFormModel } from "@/schedules/use-schedule-form-model";
import { useScheduleFormProviderSnapshot } from "@/schedules/use-schedule-form-provider-snapshot";
import type {
  ScheduleFormDisplay,
  ScheduleFormHost,
  ScheduleFormModel,
  ScheduleFormSnapshot,
  ScheduleFormState,
} from "@/schedules/schedule-form-model";
import {
  defaultPromptCacheMaxPings,
  type SchedulePromptCacheTtl,
} from "@/schedules/schedule-prompt-cache";
import { validateCron } from "@/utils/schedule-format";
import { toErrorMessage } from "@/utils/error-messages";
import { getDeviceTimeZone } from "@/utils/device-timezone";

export interface ScheduleFormSheetProps {
  serverId?: string;
  visible: boolean;
  onClose: () => void;
  mode: "create" | "edit";
  schedule?: ScheduleSummary;
  /** Create a heartbeat or scheduled prompt against an existing agent (composer + menu). */
  agentTarget?: {
    agentId: string;
    label?: string;
    initialPrompt?: string;
    asUserMessage?: boolean;
  };
  onScheduled?: () => void;
}

function parseMaxRuns(raw: string): number | null {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function requireCronCadence(
  cadence: Extract<ScheduleCadence, { type: "cron" }> | undefined,
): Extract<ScheduleCadence, { type: "cron" }> {
  if (!cadence) {
    throw new Error("Choose a cron cadence before creating this schedule");
  }
  return cadence;
}

function resolveCreateServerId(input: {
  mode: "create" | "edit";
  serverId: string | null | undefined;
  hosts: readonly ScheduleFormHost[];
}): string | null {
  if (input.mode === "edit") {
    return input.serverId ?? null;
  }
  if (input.serverId !== undefined) {
    return input.serverId;
  }
  if (input.hosts.length === 1) {
    return input.hosts[0]?.serverId ?? null;
  }
  return null;
}

function buildScheduleHostOptionTestId(serverId: string): string {
  return `schedule-host-option-${serverId}`;
}

function buildThinkingOptionTestId(optionId: string): string {
  return `schedule-thinking-option-${optionId}`;
}

function openKey(props: ScheduleFormSheetProps): string {
  if (props.mode === "edit") {
    return `edit:${props.serverId ?? ""}:${props.schedule?.id ?? ""}`;
  }
  if (props.agentTarget) {
    return `create-agent:${props.serverId ?? ""}:${props.agentTarget.agentId}:${props.agentTarget.asUserMessage ? "prompt" : "hb"}:${props.agentTarget.initialPrompt ?? ""}`;
  }
  return `create:${props.serverId ?? ""}`;
}

/** New-agent fields the form sends only when the host and the chosen model support them. */
function buildOptionalNewAgentFields(state: ScheduleFormState): {
  archiveOnFinish?: boolean;
  isolation?: "local" | "worktree";
  featureValues?: Record<string, unknown>;
} {
  return {
    ...(state.submitArchiveOnFinish !== undefined
      ? { archiveOnFinish: state.submitArchiveOnFinish }
      : {}),
    ...(state.submitIsolation !== undefined ? { isolation: state.submitIsolation } : {}),
    ...(state.submitFeatureValues !== undefined
      ? { featureValues: state.submitFeatureValues }
      : {}),
  };
}

function selectScheduleHosts(
  hosts: readonly { serverId: string; label: string }[],
): (state: ReturnType<typeof useSessionStore.getState>) => ScheduleFormHost[] {
  return (state) =>
    hosts.map((host) => ({
      serverId: host.serverId,
      label: host.label,
      supportsWorkspaceMultiplicity:
        state.sessions[host.serverId]?.serverInfo?.features?.workspaceMultiplicity === true,
      supportsScheduleFeatureValues:
        state.sessions[host.serverId]?.serverInfo?.features?.scheduleFeatureValues === true,
      supportsScheduleSkipWhileActive:
        state.sessions[host.serverId]?.serverInfo?.features?.scheduleSkipWhileActive === true,
    }));
}

function buildSnapshot(input: {
  mode: "create" | "edit";
  serverId: string | undefined;
  schedule: ScheduleSummary | undefined;
  agentTarget:
    | {
        agentId: string;
        label?: string;
        initialPrompt?: string;
        asUserMessage?: boolean;
      }
    | undefined;
  hosts: readonly ScheduleFormHost[];
  projectTargets: ReturnType<typeof buildScheduleProjectTargets>;
  preferences: FormPreferences;
  timezone: string;
}): ScheduleFormSnapshot {
  const schedule = input.schedule
    ? { ...input.schedule, serverId: input.serverId, serverName: undefined }
    : undefined;
  return {
    mode: input.mode,
    schedule,
    agentTarget: input.agentTarget
      ? {
          agentId: input.agentTarget.agentId,
          label: input.agentTarget.label,
          initialPrompt: input.agentTarget.initialPrompt,
          asUserMessage: input.agentTarget.asUserMessage,
        }
      : undefined,
    hosts: input.hosts,
    defaults: {
      serverId: resolveCreateServerId({
        mode: input.mode,
        serverId: input.serverId,
        hosts: input.hosts,
      }),
      projectTargets: input.projectTargets,
      preferences: input.preferences,
      timezone: input.timezone,
    },
  };
}

function updateSelectionPreferences(input: {
  preferences: FormPreferences;
  provider: AgentProvider;
  model: string;
  mode: string;
  thinkingOptionId: string;
  isolation: "local" | "worktree";
}): FormPreferences {
  const model = input.model.trim();
  const mode = input.mode.trim();
  const thinkingOptionId = input.thinkingOptionId.trim();
  return {
    ...mergeProviderPreferences({
      preferences: input.preferences,
      provider: input.provider,
      updates: {
        model: model || undefined,
        mode: mode || undefined,
        ...(model && thinkingOptionId ? { thinkingByModel: { [model]: thinkingOptionId } } : {}),
      },
    }),
    isolation: input.isolation,
  };
}

export function ScheduleFormSheet(props: ScheduleFormSheetProps): ReactElement | null {
  const [renderedProps, setRenderedProps] = useState<ScheduleFormSheetProps | null>(() =>
    props.visible ? props : null,
  );
  const [sheetVisible, setSheetVisible] = useState(props.visible);
  const livePropsRef = useRef(props);
  const closeRequestedRef = useRef(false);
  livePropsRef.current = props;

  useEffect(() => {
    if (props.visible) {
      if (closeRequestedRef.current) {
        return;
      }
      setRenderedProps(props);
      setSheetVisible(true);
      return;
    }
    if (renderedProps) {
      setSheetVisible(false);
    }
  }, [props, renderedProps]);

  const requestClose = useCallback(() => {
    closeRequestedRef.current = true;
    setSheetVisible(false);
  }, []);

  const handleDismiss = useCallback(() => {
    const dismissedProps = livePropsRef.current;
    closeRequestedRef.current = false;
    setRenderedProps(null);
    setSheetVisible(false);
    if (dismissedProps.visible) {
      dismissedProps.onClose();
    }
  }, []);

  if (!renderedProps) {
    return null;
  }

  return (
    <OpenScheduleFormSheet
      key={openKey(renderedProps)}
      {...renderedProps}
      visible={sheetVisible}
      onClose={requestClose}
      onDismiss={handleDismiss}
    />
  );
}

function OpenScheduleFormSheet({
  serverId,
  visible,
  onClose,
  onDismiss,
  mode,
  schedule,
  agentTarget,
  onScheduled,
}: ScheduleFormSheetProps & { onDismiss: () => void }): ReactElement {
  const { t } = useTranslation();
  const controlSize: ControlSize = "md";
  const { projects } = useProjects();
  const hostProfiles = useHosts();
  const hosts = useStoreWithEqualityFn(
    useSessionStore,
    useMemo(() => selectScheduleHosts(hostProfiles), [hostProfiles]),
    equal,
  );
  const { preferences, updatePreferences } = useFormPreferences();
  const projectTargets = useMemo(() => buildScheduleProjectTargets(projects), [projects]);
  const timezone = useMemo(getDeviceTimeZone, []);
  const snapshot = useMemo(
    () =>
      buildSnapshot({
        mode,
        serverId,
        schedule,
        agentTarget,
        hosts,
        projectTargets,
        preferences,
        timezone,
      }),
    [agentTarget, hosts, mode, preferences, projectTargets, schedule, serverId, timezone],
  );
  const model = useScheduleFormModel(snapshot);
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const providerSnapshot = useScheduleFormProviderSnapshot(model, state);
  const { agents } = useAggregatedAgents({ includeArchived: true });
  const mutationServerId = state.selectedServerId ?? serverId ?? "";
  const { createSchedule, updateSchedule, isCreating, isUpdating } = useScheduleMutations({
    serverId: mutationServerId,
  });

  const isSubmitting = isCreating || isUpdating;
  const cadenceError =
    state.cadence.type === "cron" ? validateCron(state.cadence.expression) : null;
  const canSubmit = state.canSubmit && cadenceError === null && !isSubmitting;
  const agentTargetLabel = useMemo(() => {
    const targetAgentId =
      agentTarget?.agentId ?? (schedule?.target.type === "agent" ? schedule.target.agentId : null);
    if (!targetAgentId) {
      return null;
    }
    if (agentTarget?.label?.trim()) {
      return agentTarget.label.trim();
    }
    const agent = agents.find(
      (entry) =>
        entry.serverId === (state.selectedServerId ?? serverId) && entry.id === targetAgentId,
    );
    if (!agent) {
      return t("schedules.agentUnavailable");
    }
    return agent.title?.trim() || t("schedules.untitledAgent");
  }, [agentTarget, agents, schedule, serverId, state.selectedServerId, t]);

  const persistPreferences = useCallback(async () => {
    const provider = state.selectedProvider;
    if (!provider) {
      return;
    }
    await updatePreferences((current) =>
      updateSelectionPreferences({
        preferences: current,
        provider,
        model: state.selectedModel,
        mode: state.selectedMode,
        thinkingOptionId: state.selectedThinkingOptionId,
        isolation: state.isolation,
      }),
    );
  }, [
    state.isolation,
    state.selectedMode,
    state.selectedModel,
    state.selectedProvider,
    state.selectedThinkingOptionId,
    updatePreferences,
  ]);

  const submitAgentTarget = useCallback(async (): Promise<boolean> => {
    const prompt = state.prompt.trim();
    if (!state.submitCadence || prompt.length === 0) {
      return false;
    }
    const maxRuns = parseMaxRuns(state.maxRuns);
    if (mode === "edit" && schedule) {
      await updateSchedule({
        id: schedule.id,
        prompt,
        cadence: state.submitCadence,
        ...(maxRuns != null ? { maxRuns } : {}),
      });
      return true;
    }
    const agentId = agentTarget?.agentId;
    if (!agentId) {
      return false;
    }
    const asUserMessage = Boolean(
      agentTarget?.asUserMessage ||
      (schedule?.target.type === "agent" && schedule.target.asUserMessage),
    );
    await createSchedule({
      prompt,
      cadence: requireCronCadence(state.submitCadence),
      target: {
        type: "agent",
        agentId,
        ...(asUserMessage ? { asUserMessage: true } : {}),
      },
      ...(maxRuns != null ? { maxRuns } : {}),
    });
    return true;
  }, [
    agentTarget,
    createSchedule,
    mode,
    schedule,
    state.maxRuns,
    state.prompt,
    state.submitCadence,
    updateSchedule,
  ]);

  const submitNewAgent = useCallback(async (): Promise<boolean> => {
    const provider = state.selectedProvider;
    const cwd = state.workingDir.trim();
    if (!provider || !cwd) {
      return false;
    }

    await persistPreferences();
    const maxRuns = parseMaxRuns(state.maxRuns);
    if (mode === "edit" && schedule) {
      await updateSchedule({
        id: schedule.id,
        name: state.name.trim() || null,
        prompt: state.prompt.trim(),
        ...(state.submitCadence ? { cadence: state.submitCadence } : {}),
        newAgentConfig: {
          provider,
          model: state.selectedModel || null,
          modeId: state.selectedMode || null,
          thinkingOptionId: state.selectedThinkingOptionId || null,
          cwd,
          ...buildOptionalNewAgentFields(state),
        },
        maxRuns,
        ...(state.submitSkipWhileActive !== undefined
          ? { skipWhileActive: state.submitSkipWhileActive }
          : {}),
      });
      return true;
    }

    await createSchedule({
      prompt: state.prompt.trim(),
      name: state.name.trim() || undefined,
      cadence: requireCronCadence(state.submitCadence),
      target: {
        type: "new-agent",
        config: {
          provider,
          cwd,
          model: state.selectedModel || undefined,
          modeId: state.selectedMode || undefined,
          thinkingOptionId: state.selectedThinkingOptionId || undefined,
          ...buildOptionalNewAgentFields(state),
          title: state.name.trim() || undefined,
        },
      },
      ...(maxRuns != null ? { maxRuns } : {}),
      ...(state.submitSkipWhileActive ? { skipWhileActive: true } : {}),
    });
    return true;
  }, [createSchedule, mode, persistPreferences, schedule, state, updateSchedule]);

  const handleSubmit = useCallback(async () => {
    if (!canSubmit) {
      return;
    }
    model.setSubmitError(null);
    try {
      const submitted =
        state.targetKind === "agent" ? await submitAgentTarget() : await submitNewAgent();
      if (submitted) {
        onScheduled?.();
        onClose();
      }
    } catch (error) {
      model.setSubmitError(toErrorMessage(error));
    }
  }, [canSubmit, model, onClose, onScheduled, state.targetKind, submitAgentTarget, submitNewAgent]);

  const handleSubmitPress = useCallback(() => {
    void handleSubmit();
  }, [handleSubmit]);

  const isAgentPrompt = Boolean(
    agentTarget?.asUserMessage ||
    (schedule?.target.type === "agent" && schedule.target.asUserMessage),
  );
  const isAgentTargetForm = state.targetKind === "agent";
  const header = useMemo<SheetHeader>(() => {
    if (mode === "edit") {
      if (isAgentPrompt) {
        return { title: "Edit scheduled prompt" };
      }
      return {
        title:
          schedule?.target.type === "agent" || isAgentTargetForm
            ? t("schedules.editHeartbeat")
            : t("schedules.edit"),
      };
    }
    if (isAgentPrompt) {
      return { title: "Schedule prompt" };
    }
    return { title: isAgentTargetForm ? "New heartbeat" : t("schedules.new") };
  }, [t, isAgentPrompt, isAgentTargetForm, mode, schedule?.target.type]);

  const submitLabel = useMemo(() => {
    if (mode === "edit") {
      return t("schedules.save");
    }
    if (isAgentPrompt) {
      return "Schedule prompt";
    }
    if (isAgentTargetForm) {
      return "Create heartbeat";
    }
    return t("schedules.create");
  }, [t, isAgentPrompt, isAgentTargetForm, mode]);

  const footer = useMemo(
    () => (
      <View style={styles.footer}>
        <Button
          style={styles.footerButton}
          variant="secondary"
          onPress={onClose}
          disabled={isSubmitting}
        >
          {t("common.actions.cancel")}
        </Button>
        <Button
          style={styles.footerButton}
          variant="default"
          onPress={handleSubmitPress}
          disabled={!canSubmit}
          loading={isSubmitting}
          testID="schedule-form-submit"
        >
          {submitLabel}
        </Button>
      </View>
    ),
    [canSubmit, handleSubmitPress, isSubmitting, onClose, submitLabel, t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      onDismiss={onDismiss}
      footer={footer}
      testID="schedule-form-sheet"
    >
      <ScheduleFormFields
        model={model}
        state={state}
        providerSnapshot={providerSnapshot}
        agentTargetLabel={agentTargetLabel}
        controlSize={controlSize}
        cadenceError={cadenceError}
        mutationServerId={mutationServerId}
        isAgentPrompt={isAgentPrompt}
      />
    </AdaptiveModalSheet>
  );
}

interface ScheduleFormFieldsProps {
  model: ScheduleFormModel;
  state: ScheduleFormState;
  providerSnapshot: ReturnType<typeof useScheduleFormProviderSnapshot>;
  agentTargetLabel: string | null;
  controlSize: ControlSize;
  cadenceError: string | null;
  mutationServerId: string;
  isAgentPrompt?: boolean;
}

function ScheduleFormFields({
  model,
  state,
  providerSnapshot,
  agentTargetLabel,
  controlSize,
  cadenceError,
  mutationServerId,
  isAgentPrompt = false,
}: ScheduleFormFieldsProps): ReactElement {
  const { t } = useTranslation();
  const handlePresetSelect = useCallback(
    (presetId: string) => {
      if (isTimerPresetId(presetId)) {
        model.setMaxRuns("1");
      }
    },
    [model],
  );

  if (state.targetKind === "agent") {
    return (
      <>
        <ScheduleAgentTargetField label={agentTargetLabel} size={controlSize} />
        <Field label="Prompt">
          <FormTextInput
            size={controlSize}
            testID="schedule-prompt-input"
            accessibilityLabel="Prompt"
            initialValue={state.prompt}
            onChangeText={model.setPrompt}
            placeholder={
              isAgentPrompt
                ? "Write the prompt to send to this agent..."
                : "What should this agent do on each heartbeat?"
            }
            style={styles.multilineInput}
            multiline
            numberOfLines={4}
            textAlignVertical="top"
          />
        </Field>
        <CadenceEditor
          value={state.cadence}
          onChange={model.setCadence}
          error={cadenceError ?? undefined}
          size={controlSize}
          includeTimers={isAgentPrompt}
          onPresetSelect={handlePresetSelect}
        />
        {state.submitError ? <Text style={styles.submitError}>{state.submitError}</Text> : null}
      </>
    );
  }

  return (
    <>
      <Field label={t("schedules.name")}>
        <FormTextInput
          size={controlSize}
          testID="schedule-name-input"
          accessibilityLabel={t("schedules.nameLabel")}
          initialValue={state.name}
          onChangeText={model.setName}
          placeholder={t("schedules.optional")}
          autoCapitalize="none"
          autoCorrect={false}
        />
      </Field>

      <Field label={t("schedules.prompt")}>
        <FormTextInput
          size={controlSize}
          testID="schedule-prompt-input"
          accessibilityLabel={t("schedules.prompt")}
          initialValue={state.prompt}
          onChangeText={model.setPrompt}
          placeholder={t("schedules.promptHint")}
          style={styles.multilineInput}
          multiline
          numberOfLines={4}
          textAlignVertical="top"
        />
      </Field>

      <ScheduleTargetFields
        model={model}
        state={state}
        providerSnapshot={providerSnapshot}
        agentTargetLabel={null}
        controlSize={controlSize}
        mutationServerId={mutationServerId}
      />

      <CadenceEditor
        value={state.cadence}
        onChange={model.setCadence}
        error={cadenceError ?? undefined}
        size={controlSize}
      />

      <Field label={t("schedules.maxRuns")}>
        <FormTextInput
          size={controlSize}
          testID="schedule-max-runs-input"
          accessibilityLabel={t("schedules.maxRuns")}
          initialValue={state.maxRuns}
          onChangeText={model.setMaxRuns}
          placeholder={t("schedules.unlimited")}
          keyboardType="number-pad"
        />
      </Field>

      {state.disclosure.showSkipWhileActiveField ? (
        <Field label="Skip while previous run is active">
          <Switch
            value={state.skipWhileActive}
            onValueChange={model.setSkipWhileActive}
            accessibilityLabel="Skip while previous run is active"
            testID="schedule-skip-while-active-switch"
          />
        </Field>
      ) : null}

      {state.submitError ? <Text style={styles.submitError}>{state.submitError}</Text> : null}
    </>
  );
}

interface ScheduleTargetFieldsProps {
  model: ScheduleFormModel;
  state: ScheduleFormState;
  providerSnapshot: ReturnType<typeof useScheduleFormProviderSnapshot>;
  agentTargetLabel: string | null;
  controlSize: ControlSize;
  mutationServerId: string;
}

function SchedulePromptCacheFields({
  model,
  state,
  size,
}: {
  model: ScheduleFormModel;
  state: ScheduleFormState;
  size: ControlSize;
}): ReactElement | null {
  if (!state.disclosure.showPromptCacheField) {
    return null;
  }
  return (
    <>
      <SchedulePromptCacheField model={model} state={state} size={size} />

      {state.disclosure.showCacheWarmUpField ? (
        <Field label="Cache warm-up">
          <Switch
            value={state.promptCacheWarmUp}
            onValueChange={model.setPromptCacheWarmUp}
            accessibilityLabel="Cache warm-up"
            testID="schedule-cache-warm-up-switch"
          />
        </Field>
      ) : null}

      {state.disclosure.showCacheWarmUpCapField ? (
        <ScheduleCacheWarmUpCapField model={model} state={state} size={size} />
      ) : null}
    </>
  );
}

function ScheduleTargetFields({
  model,
  state,
  providerSnapshot,
  agentTargetLabel,
  controlSize,
  mutationServerId,
}: ScheduleTargetFieldsProps): ReactElement {
  const { t } = useTranslation();
  const hostOptions = useMemo<SelectFieldOption<string>[]>(
    () =>
      state.hosts.map((host) => ({
        id: host.serverId,
        value: host.serverId,
        label: host.label,
        testID: buildScheduleHostOptionTestId(host.serverId),
      })),
    [state.hosts],
  );
  const selectedHost = state.hosts.find((host) => host.serverId === state.selectedServerId) ?? null;
  const selectedHostDisplay = useMemo<SelectFieldDisplay | null>(() => {
    if (selectedHost) {
      return { label: selectedHost.label };
    }
    if (state.selectedServerId) {
      return { label: state.selectedServerId };
    }
    return null;
  }, [selectedHost, state.selectedServerId]);
  const projectOptions = state.projectOptions;
  const modeOptions = useMemo<SelectFieldOption<string>[]>(
    () =>
      state.modeOptions.map((option) => ({
        id: option.id,
        value: option.id,
        label: option.label,
      })),
    [state.modeOptions],
  );
  const thinkingOptions = useMemo<SelectFieldOption<string>[]>(
    () =>
      state.availableThinkingOptions.map((option) => ({
        id: option.id,
        value: option.id,
        label: formatThinkingOptionLabel(option),
        testID: buildThinkingOptionTestId(option.id),
      })),
    [state.availableThinkingOptions],
  );
  const handleSelectHost = useCallback(
    (nextServerId: string) => {
      model.setHost(nextServerId);
    },
    [model],
  );
  const handleSelectProject = useCallback(
    (optionId: string, display: ScheduleFormDisplay) => {
      model.setProject(optionId, display);
    },
    [model],
  );
  const handleSelectModel = useCallback(
    (provider: AgentProvider, modelId: string) => {
      model.setModel(provider, modelId);
    },
    [model],
  );
  const handleSelectMode = useCallback(
    (modeId: string) => {
      model.setSessionMode(modeId);
    },
    [model],
  );
  const handleSelectThinking = useCallback(
    (thinkingOptionId: string) => {
      model.setThinking(thinkingOptionId);
    },
    [model],
  );
  const handleModelOpen = useCallback(() => {
    providerSnapshot.refetchIfStale(state.selectedProvider);
  }, [providerSnapshot, state.selectedProvider]);
  const handleRetryProvider = useCallback(
    (provider: AgentProvider) => {
      void providerSnapshot.refresh([provider]);
    },
    [providerSnapshot],
  );
  const renderHostOption = useCallback(
    (input: SelectFieldRenderOptionInput<string>) => <HostOptionItem {...input} />,
    [],
  );
  const renderProjectOption = useCallback(
    (input: SelectFieldRenderOptionInput<string>) => <ProjectOptionItem {...input} />,
    [],
  );
  const renderThinkingOption = useCallback(
    (input: SelectFieldRenderOptionInput<string>) => <ThinkingOptionItem {...input} />,
    [],
  );
  const hostTriggerLeading = useMemo(
    () =>
      state.selectedServerId ? (
        <HostStatusIcon serverId={state.selectedServerId} size="md" backdrop="surface2" />
      ) : null,
    [state.selectedServerId],
  );
  const modelTriggerLeading = useMemo(
    () => <ProviderGlyph provider={state.selectedProvider} serverId={state.selectedServerId} />,
    [state.selectedProvider, state.selectedServerId],
  );
  const renderModelTrigger = useCallback(
    ({
      selectedModelLabel,
      disabled,
      isOpen,
      hovered,
      pressed,
    }: {
      selectedModelLabel: string;
      onPress: () => void;
      disabled: boolean;
      isOpen: boolean;
      hovered: boolean;
      pressed: boolean;
    }): ReactNode => {
      const displayLabel = state.selectedModelDisplay?.label ?? selectedModelLabel;
      return (
        <SelectFieldTrigger
          label={displayLabel}
          isPlaceholder={!state.selectedModel}
          placeholder={displayLabel}
          leading={modelTriggerLeading}
          disabled={disabled}
          active={hovered || pressed || isOpen}
          size={controlSize}
          testID="schedule-model-trigger"
        />
      );
    },
    [controlSize, modelTriggerLeading, state.selectedModel, state.selectedModelDisplay],
  );

  if (state.targetKind === "agent") {
    return <ScheduleAgentTargetField label={agentTargetLabel} size={controlSize} />;
  }

  return (
    <>
      {state.mode === "edit" || state.hosts.length > 1 ? (
        <SelectField
          label={t("newWorkspace.fields.host")}
          value={state.selectedServerId}
          selectedDisplay={selectedHostDisplay}
          options={hostOptions}
          onChange={handleSelectHost}
          placeholder={t("schedules.selectHost")}
          emptyText={t("schedules.noHosts")}
          disabled={state.mode === "edit"}
          searchable={false}
          title={t("newWorkspace.fields.host")}
          size={controlSize}
          triggerLeading={hostTriggerLeading}
          triggerTestID="schedule-host-trigger"
          renderOption={renderHostOption}
        />
      ) : null}

      {state.disclosure.showProjectField ? (
        <SelectField
          label={t("newWorkspace.fields.project")}
          value={state.selectedProjectOptionId || null}
          selectedDisplay={state.projectDisplay}
          options={projectOptions}
          onChange={handleSelectProject}
          placeholder={t("schedules.selectProject")}
          emptyText={t("schedules.noProjects")}
          disabled={!state.selectedServerId}
          hint={!state.selectedServerId ? t("schedules.hostFirst") : undefined}
          searchable
          searchPlaceholder={t("schedules.searchProjects")}
          title={t("schedules.selectProject")}
          size={controlSize}
          triggerTestID="schedule-project-trigger"
          renderOption={renderProjectOption}
        />
      ) : null}

      {state.disclosure.showModelField ? (
        <Field label={t("modelSelector.model")}>
          <CombinedModelSelector
            providers={state.modelSelectorProviders}
            selectedProvider={state.selectedProvider ?? ""}
            selectedModel={state.selectedModel}
            onSelect={handleSelectModel}
            isLoading={providerSnapshot.isLoading || providerSnapshot.isFetching}
            renderTrigger={renderModelTrigger}
            triggerFill
            serverId={mutationServerId}
            disabled={!state.selectedServerId}
            onOpen={handleModelOpen}
            onRetryProvider={handleRetryProvider}
            isRetryingProvider={providerSnapshot.isRefreshing}
          />
        </Field>
      ) : null}

      {state.disclosure.showThinkingField ? (
        <SelectField
          label={t("schedules.thinking")}
          value={state.selectedThinkingOptionId || null}
          selectedDisplay={state.selectedThinkingDisplay}
          options={thinkingOptions}
          onChange={handleSelectThinking}
          placeholder={t("schedules.selectThinking")}
          emptyText={t("schedules.noThinking")}
          searchable={thinkingOptions.length > 6}
          title={t("schedules.selectThinking")}
          size={controlSize}
          triggerTestID="schedule-thinking-trigger"
          renderOption={renderThinkingOption}
        />
      ) : null}

      {state.disclosure.showModeField ? (
        <SelectField
          label={t("schedules.mode")}
          value={state.selectedMode || null}
          selectedDisplay={state.selectedMode ? state.selectedModeDisplay : null}
          options={modeOptions}
          onChange={handleSelectMode}
          placeholder={t("schedules.defaultMode")}
          emptyText={t("schedules.noModeOptions")}
          disabled={modeOptions.length === 0}
          hint={modeOptions.length === 0 ? t("schedules.noModes") : undefined}
          searchable={modeOptions.length > 6}
          title={t("schedules.selectMode")}
          size={controlSize}
          triggerTestID="schedule-mode-trigger"
        />
      ) : null}

      <SchedulePromptCacheFields model={model} state={state} size={controlSize} />

      {state.disclosure.showIsolationField ? (
        <ScheduleIsolationField model={model} state={state} size={controlSize} />
      ) : null}

      {state.disclosure.showArchiveOnFinishField ? (
        <Field label={t("schedules.archive")}>
          <Switch
            value={state.archiveOnFinish}
            onValueChange={model.setArchiveOnFinish}
            accessibilityLabel={t("schedules.archive")}
            testID="schedule-archive-on-finish-switch"
          />
        </Field>
      ) : null}
    </>
  );
}

const PROMPT_CACHE_TTL_OPTIONS: SelectFieldOption<SchedulePromptCacheTtl>[] = [
  { id: "default", value: "default", label: "Auto", testID: "schedule-cache-window-default" },
  { id: "5m", value: "5m", label: "5m", testID: "schedule-cache-window-5m" },
  { id: "1h", value: "1h", label: "1h", testID: "schedule-cache-window-1h" },
];

function SchedulePromptCacheField({
  model,
  state,
  size,
}: {
  model: ScheduleFormModel;
  state: ScheduleFormState;
  size: ControlSize;
}): ReactElement {
  const selected = PROMPT_CACHE_TTL_OPTIONS.find(
    (option) => option.value === state.promptCache.ttl,
  );
  const selectedDisplay = useMemo<SelectFieldDisplay | null>(
    () => (selected ? { label: selected.label } : null),
    [selected],
  );
  return (
    <SelectField
      label="Cache window"
      value={state.promptCache.ttl}
      selectedDisplay={selectedDisplay}
      options={PROMPT_CACHE_TTL_OPTIONS}
      onChange={model.setPromptCacheTtl}
      placeholder="Auto"
      emptyText="No cache windows"
      searchable={false}
      title="Cache window"
      size={size}
      triggerTestID="schedule-cache-window-trigger"
    />
  );
}

function formatWarmUpCapDuration(ttl: "5m" | "1h", pings: number): string {
  if (ttl === "5m") {
    return `~${pings * 4}m`;
  }
  return `~${pings}h`;
}

function ScheduleCacheWarmUpCapField({
  model,
  state,
  size,
}: {
  model: ScheduleFormModel;
  state: ScheduleFormState;
  size: ControlSize;
}): ReactElement | null {
  const ttl = state.promptCache.ttl;
  const options = useMemo<SelectFieldOption<string>[]>(() => {
    if (ttl === "default") return [];
    const defaultPings = defaultPromptCacheMaxPings(ttl);
    const items: SelectFieldOption<string>[] = [
      {
        id: "default",
        value: "default",
        label: `Default (${defaultPings} pings · ${formatWarmUpCapDuration(ttl, defaultPings)})`,
      },
    ];
    for (let pings = 1; pings <= defaultPings; pings++) {
      const noun = pings === 1 ? "ping" : "pings";
      const value = String(pings);
      items.push({
        id: value,
        value,
        label: `${pings} ${noun} (${formatWarmUpCapDuration(ttl, pings)})`,
      });
    }
    return items;
  }, [ttl]);

  const selectedValue =
    state.promptCache.maxPings === null ? "default" : String(state.promptCache.maxPings);
  const selectedDisplay = useMemo<SelectFieldDisplay | null>(() => {
    const match = options.find((option) => option.value === selectedValue);
    return match ? { label: match.label } : null;
  }, [options, selectedValue]);

  const handleChange = useCallback(
    (value: string) => {
      if (value === "default") {
        model.setPromptCacheMaxPings(null);
        return;
      }
      const maxPings = ttl === "default" ? 12 : defaultPromptCacheMaxPings(ttl);
      const parsed = Number.parseInt(value, 10);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= maxPings) {
        model.setPromptCacheMaxPings(parsed);
      }
    },
    [model, ttl],
  );

  if (ttl === "default") return null;

  return (
    <SelectField
      label="Warm-up cap"
      value={selectedValue}
      selectedDisplay={selectedDisplay}
      options={options}
      onChange={handleChange}
      placeholder="Default"
      emptyText="No options"
      searchable={false}
      title="Warm-up cap"
      size={size}
      triggerTestID="schedule-cache-warm-up-cap-trigger"
    />
  );
}

function ScheduleIsolationField({
  model,
  state,
  size,
}: {
  model: ScheduleFormModel;
  state: ScheduleFormState;
  size: ControlSize;
}): ReactElement {
  const { t } = useTranslation();
  const options = useMemo<SelectFieldOption<"local" | "worktree">[]>(
    () => [
      {
        id: "local",
        value: "local",
        label: t("newWorkspace.isolation.local"),
        testID: "schedule-isolation-local",
      },
      {
        id: "worktree",
        value: "worktree",
        label: t("newWorkspace.isolation.worktree"),
        testID: "schedule-isolation-worktree",
      },
    ],
    [t],
  );
  const selectedDisplay = useMemo<SelectFieldDisplay>(
    () => ({
      label:
        state.effectiveIsolation === "worktree"
          ? t("newWorkspace.isolation.worktree")
          : t("newWorkspace.isolation.local"),
    }),
    [state.effectiveIsolation, t],
  );
  const triggerLeading = useMemo(
    () => (
      <View style={styles.optionIconBox}>
        {state.effectiveIsolation === "worktree" ? (
          <GitBranch size={16} color={styles.providerIcon.color} />
        ) : (
          <Folder size={16} color={styles.providerIcon.color} />
        )}
      </View>
    ),
    [state.effectiveIsolation],
  );
  const handleSelectIsolation = useCallback(
    (value: "local" | "worktree") => {
      model.setIsolation(value);
    },
    [model],
  );
  const renderIsolationOption = useCallback(
    (input: SelectFieldRenderOptionInput<"local" | "worktree">) => (
      <IsolationOptionItem {...input} />
    ),
    [],
  );

  return (
    <SelectField
      label={t("newWorkspace.isolation.label")}
      value={state.effectiveIsolation}
      selectedDisplay={selectedDisplay}
      options={options}
      onChange={handleSelectIsolation}
      placeholder={t("schedules.selectIsolation")}
      emptyText={t("schedules.noIsolation")}
      searchable={false}
      title={t("newWorkspace.isolation.label")}
      size={size}
      testID="schedule-isolation"
      triggerTestID="schedule-isolation-trigger"
      triggerLeading={triggerLeading}
      renderOption={renderIsolationOption}
    />
  );
}

function ScheduleAgentTargetField({
  label,
  size,
}: {
  label: string | null;
  size: ControlSize;
}): ReactElement {
  const { t } = useTranslation();
  const fieldStyle = useMemo(
    () => [styles.readonlyField, size === "sm" ? styles.readonlyFieldSm : styles.readonlyFieldMd],
    [size],
  );
  const textStyle = useMemo(
    () => [styles.readonlyText, size === "sm" ? styles.readonlyTextSm : styles.readonlyTextMd],
    [size],
  );

  return (
    <Field label={t("schedules.target")}>
      <View style={fieldStyle} testID="schedule-agent-target">
        <Text style={textStyle} numberOfLines={1}>
          {label}
        </Text>
      </View>
    </Field>
  );
}

function IsolationOptionItem({
  option,
  selected,
  active,
  onPress,
}: SelectFieldRenderOptionInput<"local" | "worktree">): ReactElement {
  const leadingSlot = useMemo(
    () => (
      <View style={styles.optionIconBox}>
        {option.value === "worktree" ? (
          <GitBranch size={16} color={styles.providerIcon.color} />
        ) : (
          <Folder size={16} color={styles.providerIcon.color} />
        )}
      </View>
    ),
    [option.value],
  );

  return (
    <ComboboxItem
      testID={option.testID}
      label={option.label}
      selected={selected}
      active={active}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

function HostOptionItem({
  option,
  selected,
  active,
  onPress,
}: SelectFieldRenderOptionInput<string>): ReactElement {
  const leadingSlot = useMemo(
    () => (
      <HostStatusIcon
        serverId={option.value}
        size="md"
        backdrop={active ? "surface1" : "surface0"}
      />
    ),
    [active, option.value],
  );

  return (
    <ComboboxItem
      testID={option.testID}
      label={option.label}
      selected={selected}
      active={active}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

function ProjectOptionItem({
  option,
  selected,
  active,
  onPress,
}: SelectFieldRenderOptionInput<string>): ReactElement {
  const leadingSlot = useMemo(
    () => (
      <View style={styles.optionIconBox}>
        <Folder size={16} color={styles.providerIcon.color} />
      </View>
    ),
    [],
  );

  return (
    <ComboboxItem
      testID={option.testID}
      label={option.label}
      selected={selected}
      active={active}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

function ThinkingOptionItem({
  option,
  selected,
  active,
  onPress,
}: SelectFieldRenderOptionInput<string>): ReactElement {
  const leadingSlot = useMemo(
    () => (
      <View style={styles.optionIconBox}>
        <Brain size={16} color={styles.providerIcon.color} />
      </View>
    ),
    [],
  );

  return (
    <ComboboxItem
      testID={option.testID}
      label={option.label}
      selected={selected}
      active={active}
      onPress={onPress}
      leadingSlot={leadingSlot}
    />
  );
}

function ProviderGlyph({
  provider,
  serverId,
}: {
  provider: string | null;
  serverId: string | null;
}): ReactElement | null {
  const Icon = useProviderIcon(provider ?? "", serverId);
  if (!provider) {
    return null;
  }
  return <Icon size={16} color={styles.providerIcon.color} />;
}

const styles = StyleSheet.create((theme) => {
  const geometry = createControlGeometry(theme);

  return {
    multilineInput: {
      minHeight: 96,
    },
    readonlyField: {
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: theme.colors.surface2,
      borderWidth: 1,
      borderColor: theme.colors.border,
    },
    readonlyFieldSm: {
      ...geometry.formTextInputSm,
    },
    readonlyFieldMd: {
      ...geometry.formTextInputMd,
    },
    readonlyText: {
      flex: 1,
      minWidth: 0,
      color: theme.colors.foreground,
    },
    readonlyTextSm: {
      fontSize: theme.fontSize.base,
    },
    readonlyTextMd: {
      fontSize: theme.fontSize.base,
    },
    optionIconBox: {
      width: 18,
      height: 18,
      alignItems: "center",
      justifyContent: "center",
    },
    footer: {
      flex: 1,
      flexDirection: "row",
      gap: theme.spacing[3],
    },
    footerButton: {
      flex: 1,
    },
    submitError: {
      color: theme.colors.palette.red[300],
      fontSize: theme.fontSize.sm,
    },
    providerIcon: {
      color: theme.colors.foregroundMuted,
    },
  };
});
