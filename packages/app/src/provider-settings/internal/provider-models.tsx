import type { TFunction } from "i18next";
import AlertTriangle from "lucide-react-native/icons/triangle-alert";
import Brain from "lucide-react-native/icons/brain";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import FileText from "lucide-react-native/icons/file-text";
import ImageIcon from "lucide-react-native/icons/image";
import Mic from "lucide-react-native/icons/mic";
import Minus from "lucide-react-native/icons/minus";
import Pencil from "lucide-react-native/icons/pencil";
import Plus from "lucide-react-native/icons/plus";
import Trash2 from "lucide-react-native/icons/trash";
import Type from "lucide-react-native/icons/type";
import Video from "lucide-react-native/icons/video";
import Wrench from "lucide-react-native/icons/wrench";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type PressableStateCallbackType, ScrollView, Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { AgentModelDefinition, AgentProvider } from "@getpaseo/protocol/agent-types";
import type { ProviderProfileModel } from "@getpaseo/protocol/provider-config";
import { compareMatchScores, scoreTextFields } from "@getpaseo/protocol/search/text-match";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import {
  AUTO_COMPACT_THRESHOLD_PERCENT_DEFAULT,
  AUTO_COMPACT_THRESHOLD_PERCENT_MAX,
  AUTO_COMPACT_THRESHOLD_PERCENT_MIN,
  applyCandidateToFields,
  buildSavedCustomModel,
  candidateSourceId,
  computeAutoCompactWindowTokens,
  CUSTOM_MODEL_METADATA_SOURCE_ID,
  describeCandidateOption,
  formatTokenCount,
  normalizeAutoCompactThresholdPercent,
  parsePositiveTokenInput,
  resolveCustomModelFormFields,
  resolveCustomModelLookup,
  type CustomModelFormMode,
  type ModelsDevCandidateLike,
} from "@/components/provider-custom-model-form";
import { SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { bySizing, TOUCH_TARGET } from "@/components/ui/control-geometry";
import { IndependentScrollBoundary } from "@/components/ui/independent-scroll-boundary";
import { ToolbarButton, paneContentToolbarIconSize } from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SearchField } from "@/components/ui/search-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsCompactFormFactor } from "@/constants/layout";
import { FormTextInput } from "@/components/ui/form-field";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useProviderSettingsStore } from "@/stores/provider-settings-store";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import {
  resolveProviderDiscoveredModels,
  type ProviderDiscoveredModelsCache,
} from "./discovered-models";
import type { ProviderEntry } from "./provider-config";
import { ProviderRefreshButton, useCheckedLabel, type ProviderRefresh } from "./provider-refresh";
import { arrangeShownFirst, countShownModels } from "./shown-models";
import { useShownModelsEditor, type ShownModelsEditor } from "./use-shown-models";

const ThemedTrash = withUnistyles(Trash2);
const ThemedPencil = withUnistyles(Pencil);
const ThemedCapacityWarning = withUnistyles(AlertTriangle);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedMinus = withUnistyles(Minus);
const ThemedPlus = withUnistyles(Plus);
const ThemedType = withUnistyles(Type);
const ThemedImageIcon = withUnistyles(ImageIcon);
const ThemedMic = withUnistyles(Mic);
const ThemedVideo = withUnistyles(Video);
const ThemedFileText = withUnistyles(FileText);
const ThemedWrench = withUnistyles(Wrench);
const ThemedBrain = withUnistyles(Brain);

const destructiveColorMapping = (theme: Theme) => ({ color: theme.colors.destructive });
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const capacityWarningMapping = (theme: Theme) => ({ color: theme.colors.palette.amber[500] });

const ADD_CUSTOM_MODEL_MODE = { kind: "add" } as const;

function rankModels<T>(items: T[], query: string, fields: (item: T) => string[]): T[] {
  if (!query) return items;
  const scored = items
    .map((item) => ({ item, score: scoreTextFields(query, fields(item)) }))
    .filter(
      (entry): entry is { item: T; score: NonNullable<typeof entry.score> } => entry.score !== null,
    );
  scored.sort((a, b) => compareMatchScores(a.score, b.score));
  return scored.map((entry) => entry.item);
}

function resolveCustomModelSaveLabel(
  t: TFunction,
  options: { isEdit: boolean; saving: boolean },
): string {
  if (options.saving) {
    return options.isEdit
      ? t("settings.providers.models.saving")
      : t("settings.providers.models.adding");
  }
  return options.isEdit ? t("settings.providers.models.save") : t("settings.providers.models.add");
}

function buildCustomModelList(
  additionalModels: ProviderProfileModel[],
  nextModel: ProviderProfileModel,
  originalId: string | null,
): ProviderProfileModel[] {
  if (originalId === null) {
    return [...additionalModels, nextModel];
  }
  return additionalModels.map((model) => (model.id === originalId ? nextModel : model));
}

function resolveSelectedCandidate(
  sourceId: string,
  candidates: ModelsDevCandidateLike[],
  summary: ModelsDevCandidateLike | null,
): ModelsDevCandidateLike | null {
  if (sourceId === CUSTOM_MODEL_METADATA_SOURCE_ID) {
    return null;
  }
  return candidates.find((entry) => candidateSourceId(entry) === sourceId) ?? summary;
}

function createEmptyAutofillSnapshot(): {
  label: string;
  contextWindow: string;
  maxOutput: string;
} {
  return { label: "", contextWindow: "", maxOutput: "" };
}

function clampAutoCompactThresholdPercent(value: number): number {
  return normalizeAutoCompactThresholdPercent(
    Math.min(
      AUTO_COMPACT_THRESHOLD_PERCENT_MAX,
      Math.max(AUTO_COMPACT_THRESHOLD_PERCENT_MIN, Math.round(value)),
    ),
  );
}

/**
 * A provider's models: search, the ones it reports, and the ones added by hand. The caller decides
 * whether it appears and whether the provider's own models are listed.
 */
export function ProviderModels({
  serverId,
  entry,
  refresh,
}: {
  serverId: string;
  entry: ProviderEntry;
  /**
   * Lists the models the provider reports, with search and the way to ask for them again. Null for
   * a provider that is not running, which reports none.
   */
  refresh: ProviderRefresh | null;
}) {
  const { t } = useTranslation();
  const provider = entry.provider;
  const discovered = refresh !== null;
  const { config, patchConfig } = useDaemonConfig(serverId);
  const { refresh: refreshSnapshot } = useProvidersSnapshot(serverId);
  const [query, setQuery] = useState("");
  const [formMode, setFormMode] = useState<CustomModelFormMode | null>(null);
  const [deletingModelId, setDeletingModelId] = useState<string | null>(null);

  const additionalModels = useMemo(
    () => config?.providers?.[provider]?.additionalModels ?? [],
    [config?.providers, provider],
  );
  const loading = entry.status === "loading";
  // A refresh briefly empties the snapshot's models; keep the last list on screen meanwhile.
  const discoveredCacheRef = useRef<ProviderDiscoveredModelsCache | null>(null);
  const { models: discoveredModels, cache } = resolveProviderDiscoveredModels({
    serverId,
    provider,
    currentModels: entry.models,
    providerSnapshotRefreshing: loading,
    previousCache: discoveredCacheRef.current,
  });
  discoveredCacheRef.current = cache;

  // Search shows only beside the provider's own models; a query typed then must not hide custom ones.
  const q = discovered ? query.trim() : "";

  // COMPAT(providerShownModels): added in v0.18.1, remove gate after 2027-05-28.
  const curationSupported = useHostFeature(serverId, "providerShownModels");
  const curating = discovered && curationSupported && config !== null;
  const shownEditor = useShownModelsEditor({ provider, config, patchConfig });
  // Shown models list first, but a check never moves a row under the pointer: the order is taken
  // when the page opens, a search ends, or the list is reset, and holds while the user checks.
  const arrangementKey = `${q === "" ? "browse" : "search"}:${curating}:${shownEditor.revision}`;
  const [arrangement, setArrangement] = useState({
    key: arrangementKey,
    shownModels: shownEditor.shownModels,
  });
  if (arrangement.key !== arrangementKey) {
    setArrangement({ key: arrangementKey, shownModels: shownEditor.shownModels });
  }
  const filteredDiscovered = useMemo(
    () =>
      q === "" && curating
        ? arrangeShownFirst(discoveredModels, arrangement.shownModels)
        : rankModels(discoveredModels, q, (m) => [m.label, m.id, m.description ?? ""]),
    [arrangement.shownModels, curating, discoveredModels, q],
  );
  const filteredCustom = useMemo(
    () => rankModels(additionalModels, q, (m) => [m.label, m.id]),
    [additionalModels, q],
  );

  const handleOpenAddSheet = useCallback(() => setFormMode({ kind: "add" }), []);
  const handleCloseFormSheet = useCallback(() => setFormMode(null), []);
  const handleEditCustom = useCallback((model: ProviderProfileModel) => {
    setFormMode({ kind: "edit", model });
  }, []);
  const handleConfigureDiscovered = useCallback(
    (model: AgentModelDefinition) => {
      const existingModel = additionalModels.find((candidate) => candidate.id === model.id);
      if (existingModel) {
        setFormMode({ kind: "edit", model: existingModel });
        return;
      }
      setFormMode({
        kind: "add",
        modelId: model.id,
        candidates: model.modelsDevCandidates,
      });
    },
    [additionalModels],
  );

  const consumeConfigureModelId = useProviderSettingsStore(
    (state) => state.consumeConfigureModelId,
  );
  useEffect(() => {
    if (discoveredModels.length === 0) return;
    const modelId = consumeConfigureModelId();
    if (!modelId) return;
    const model = discoveredModels.find((candidate) => candidate.id === modelId);
    if (!model) return;
    handleConfigureDiscovered(model);
  }, [consumeConfigureModelId, discoveredModels, handleConfigureDiscovered]);

  const handleRefreshAfterSave = useCallback(
    () => refreshSnapshot([provider as AgentProvider]),
    [provider, refreshSnapshot],
  );

  const handleDeleteCustom = useCallback(
    (modelId: string) => {
      setDeletingModelId(modelId);
      void patchConfig({
        providers: {
          [provider]: {
            additionalModels: additionalModels.filter((model) => model.id !== modelId),
          },
        },
      })
        .then(() => {
          void refreshSnapshot([provider as AgentProvider]).catch(() => undefined);
          return undefined;
        })
        .finally(() => {
          setDeletingModelId((current) => (current === modelId ? null : current));
        });
    },
    [additionalModels, patchConfig, provider, refreshSnapshot],
  );

  const customTrailing = useMemo(
    () => (
      <View style={styles.headerTrailing}>
        {additionalModels.length > 0 ? (
          <Text style={settingsStyles.sectionHeaderTitle}>{additionalModels.length}</Text>
        ) : null}
        <Button
          variant="ghost"
          leftIcon={Plus}
          onPress={handleOpenAddSheet}
          accessibilityLabel={t("settings.providers.models.addModel")}
          testID="provider-add-model"
        />
      </View>
    ),
    [additionalModels.length, handleOpenAddSheet, t],
  );

  const discoveredTrailing = useMemo(
    () =>
      refresh ? <DiscoveredTrailing count={discoveredModels.length} refresh={refresh} /> : null,
    [discoveredModels.length, refresh],
  );

  let discoveredBody: React.ReactNode;
  if (discoveredModels.length === 0) {
    discoveredBody = (
      <MutedRow>
        {loading
          ? t("settings.providers.models.loading")
          : t("settings.providers.models.noneDetected")}
      </MutedRow>
    );
  } else if (filteredDiscovered.length === 0) {
    discoveredBody = <MutedRow>{t("settings.providers.models.noSearchMatches")}</MutedRow>;
  } else {
    discoveredBody = filteredDiscovered.map((model, index) =>
      curating ? (
        <ShownModelRow
          key={model.id}
          model={model}
          first={index === 0}
          checked={shownEditor.shownModels.includes(model.id)}
          onToggle={shownEditor.toggle}
          onConfigure={handleConfigureDiscovered}
        />
      ) : (
        <DiscoveredModelRow
          key={model.id}
          model={model}
          first={index === 0}
          onConfigure={handleConfigureDiscovered}
        />
      ),
    );
  }

  let customBody: React.ReactNode;
  if (additionalModels.length === 0) {
    customBody = <MutedRow>{t("settings.providers.models.noCustom")}</MutedRow>;
  } else if (filteredCustom.length === 0) {
    customBody = <MutedRow>{t("settings.providers.models.noSearchMatches")}</MutedRow>;
  } else {
    customBody = filteredCustom.map((model, index) => (
      <CustomModelRow
        key={model.id}
        model={model}
        first={index === 0}
        deleting={deletingModelId === model.id}
        onEdit={handleEditCustom}
        onDelete={handleDeleteCustom}
      />
    ));
  }

  return (
    <View testID="provider-models">
      {discovered ? (
        <SettingsSection
          title={t("settings.providers.models.title")}
          trailing={discoveredTrailing}
          info={curating ? t("settings.providers.models.shownInfo") : undefined}
        >
          <View style={styles.searchRow}>
            <SearchField
              value={query}
              onChangeText={setQuery}
              placeholder={t("settings.providers.models.searchPlaceholder")}
              clearAccessibilityLabel={t("providerCatalog.clearSearch")}
              fullWidth
              testID="provider-settings-search"
            />
          </View>
          <View style={settingsStyles.card}>
            {curating && discoveredModels.length > 0 ? (
              <ShownModelsBar
                count={countShownModels(discoveredModels, shownEditor.shownModels)}
                onReset={shownEditor.reset}
              />
            ) : null}
            {/* A provider can report hundreds of models; the rest of the page stays in reach. */}
            <IndependentScrollBoundary activateOnStart={false}>
              <ScrollView
                // Android scrolls a ScrollView nested in the page or the sheet only with this flag.
                nestedScrollEnabled
                style={[styles.discoveredList, curating && settingsStyles.rowBorder]}
                testID="provider-discovered-models"
              >
                {discoveredBody}
              </ScrollView>
            </IndependentScrollBoundary>
          </View>
        </SettingsSection>
      ) : null}
      <SettingsSection title={t("settings.providers.models.custom")} trailing={customTrailing}>
        <View style={settingsStyles.card}>{customBody}</View>
      </SettingsSection>
      <CustomModelFormSheet
        serverId={serverId}
        provider={provider}
        additionalModels={additionalModels}
        visible={formMode !== null}
        mode={formMode ?? ADD_CUSTOM_MODEL_MODE}
        onClose={handleCloseFormSheet}
        onSaved={handleRefreshAfterSave}
      />
    </View>
  );
}

/** How many models the provider reports, when it last reported them, and the way to ask again. */
function DiscoveredTrailing({ count, refresh }: { count: number; refresh: ProviderRefresh }) {
  const checked = useCheckedLabel(refresh);
  const facts = [count > 0 ? String(count) : null, checked].filter(Boolean).join(" · ");
  return (
    <View style={styles.headerTrailing}>
      {facts ? (
        <Text style={[settingsStyles.sectionHeaderTitle, styles.headerFacts]} numberOfLines={1}>
          {facts}
        </Text>
      ) : null}
      <ProviderRefreshButton refresh={refresh} form="icon" />
    </View>
  );
}

function MutedRow({ children }: { children: string }) {
  return (
    <View style={styles.modelRow}>
      <Text style={settingsStyles.sectionHeaderTitle}>{children}</Text>
    </View>
  );
}

function CapacityConfigActions({
  model,
  onConfigure,
}: {
  model: AgentModelDefinition;
  onConfigure: (model: AgentModelDefinition) => void;
}) {
  const { t } = useTranslation();
  const capacityWarning = t("settings.providers.models.capacityWarning");
  const warningButtonStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.capacityWarningButton,
      (Boolean(hovered) || pressed) && styles.capacityWarningButtonHovered,
    ],
    [],
  );
  const handleConfigure = useCallback(() => onConfigure(model), [model, onConfigure]);

  return (
    <View style={styles.modelRowActions}>
      <Tooltip enabledOnDesktop enabledOnMobile={true}>
        <TooltipTrigger
          style={warningButtonStyle}
          hitSlop={8}
          onPress={handleConfigure}
          accessibilityRole="button"
          accessibilityLabel={capacityWarning}
          testID={`capacity-warning-${model.id}`}
        >
          <ThemedCapacityWarning size={ICON_SIZE.sm} uniProps={capacityWarningMapping} />
        </TooltipTrigger>
        <TooltipContent side="top" align="center" offset={8}>
          <Text style={styles.tooltipText}>{capacityWarning}</Text>
        </TooltipContent>
      </Tooltip>
      <Button
        variant="secondary"
        size="sm"
        onPress={handleConfigure}
        testID={`capacity-configure-${model.id}`}
      >
        {t("settings.providers.models.configure")}
      </Button>
    </View>
  );
}

function DiscoveredModelRow({
  model,
  first,
  onConfigure,
}: {
  model: AgentModelDefinition;
  first: boolean;
  onConfigure: (model: AgentModelDefinition) => void;
}) {
  return (
    <View style={[styles.modelRow, !first && settingsStyles.rowBorder]}>
      <ModelRowText model={model} />
      {model.needsCapacityConfig === true ? (
        <>
          <View style={styles.modelRowFiller} />
          <CapacityConfigActions model={model} onConfigure={onConfigure} />
        </>
      ) : null}
    </View>
  );
}

/** How many models pickers show first, and the way back to showing all of them. */
function ShownModelsBar({ count, onReset }: { count: number; onReset: () => void }) {
  const { t } = useTranslation();
  return (
    <SettingsRow
      label={
        count > 0
          ? t("settings.providers.models.shownCount", { count })
          : t("settings.providers.models.allShown")
      }
      testID="provider-shown-models-bar"
    >
      {/* Always drawn, so the first check does not move the list below. */}
      <Button
        variant="secondary"
        onPress={onReset}
        disabled={count === 0}
        accessibilityLabel={t("settings.providers.models.resetShownLabel")}
        testID="provider-shown-models-reset"
      >
        {t("settings.providers.models.resetShown")}
      </Button>
    </SettingsRow>
  );
}

function ShownModelRow({
  model,
  first,
  checked,
  onToggle,
  onConfigure,
}: {
  model: AgentModelDefinition;
  first: boolean;
  checked: boolean;
  onToggle: ShownModelsEditor["toggle"];
  onConfigure: (model: AgentModelDefinition) => void;
}) {
  const handleToggle = useCallback(() => onToggle(model.id), [model.id, onToggle]);
  if (model.needsCapacityConfig !== true) {
    return (
      <CheckboxRow
        checked={checked}
        onToggle={handleToggle}
        accessibilityLabel={model.label}
        style={[styles.modelRow, styles.shownModelRow, !first && settingsStyles.rowBorder]}
        testID={`provider-shown-model-${model.id}`}
      >
        <ModelRowText model={model} />
      </CheckboxRow>
    );
  }
  return (
    <View style={[styles.shownModelRowWithActions, !first && settingsStyles.rowBorder]}>
      <CheckboxRow
        checked={checked}
        onToggle={handleToggle}
        accessibilityLabel={model.label}
        style={[styles.modelRow, styles.shownModelRow, styles.shownModelCheckboxFlex]}
        testID={`provider-shown-model-${model.id}`}
      >
        <ModelRowText model={model} />
      </CheckboxRow>
      <View style={styles.shownModelTrailingActions}>
        <CapacityConfigActions model={model} onConfigure={onConfigure} />
      </View>
    </View>
  );
}

function ModelRowText({ model }: { model: AgentModelDefinition }) {
  return (
    <>
      <Text style={styles.modelTitle} numberOfLines={1}>
        {model.label}
      </Text>
      <Text style={styles.monoHint} numberOfLines={1} selectable dataSet={CODE_SURFACE_DATASET}>
        {model.id}
      </Text>
      {model.description ? (
        <Text style={styles.descriptionInline} numberOfLines={1}>
          {model.description}
        </Text>
      ) : null}
    </>
  );
}

function CustomModelRow({
  model,
  first,
  deleting,
  onEdit,
  onDelete,
}: {
  model: ProviderProfileModel;
  first: boolean;
  deleting: boolean;
  onEdit: (model: ProviderProfileModel) => void;
  onDelete: (modelId: string) => void;
}) {
  const { t } = useTranslation();
  const compact = useIsCompactFormFactor();
  const handleEdit = useCallback(() => onEdit(model), [model, onEdit]);
  const handleDelete = useCallback(() => onDelete(model.id), [model.id, onDelete]);
  const contextWindowLabel = formatTokenCount(model.contextWindowMaxTokens);
  const maxOutputLabel = formatTokenCount(model.maxOutputTokens);
  const limitsLabel = [contextWindowLabel, maxOutputLabel ? `out ${maxOutputLabel}` : null]
    .filter(Boolean)
    .join(" · ");

  return (
    <View style={[styles.modelRow, !first && settingsStyles.rowBorder]}>
      <Text style={[styles.modelTitle, styles.customModelText]} numberOfLines={1}>
        {model.label}
      </Text>
      <Text
        style={[styles.monoHint, styles.customModelText]}
        numberOfLines={1}
        selectable
        dataSet={CODE_SURFACE_DATASET}
      >
        {model.id}
      </Text>
      {limitsLabel ? (
        <Text style={styles.descriptionInline} numberOfLines={1}>
          {limitsLabel}
        </Text>
      ) : null}
      <View style={styles.modelRowFiller} />
      <ToolbarButton
        label={t("settings.providers.models.editModel", { id: model.id })}
        onPress={handleEdit}
        disabled={deleting}
        compact={compact}
        testID={`custom-model-edit-${model.id}`}
      >
        <ThemedPencil size={paneContentToolbarIconSize(compact)} uniProps={mutedColorMapping} />
      </ToolbarButton>
      <ToolbarButton
        label={t("settings.providers.models.removeModel", { id: model.id })}
        onPress={handleDelete}
        disabled={deleting}
        compact={compact}
      >
        <ThemedTrash
          size={paneContentToolbarIconSize(compact)}
          uniProps={destructiveColorMapping}
        />
      </ToolbarButton>
    </View>
  );
}

function modalityIcon(kind: string) {
  const size = 14;
  switch (kind) {
    case "text":
      return <ThemedType size={size} uniProps={mutedColorMapping} />;
    case "image":
      return <ThemedImageIcon size={size} uniProps={mutedColorMapping} />;
    case "audio":
      return <ThemedMic size={size} uniProps={mutedColorMapping} />;
    case "video":
      return <ThemedVideo size={size} uniProps={mutedColorMapping} />;
    case "pdf":
      return <ThemedFileText size={size} uniProps={mutedColorMapping} />;
    default:
      return <ThemedType size={size} uniProps={mutedColorMapping} />;
  }
}

function capabilityIcon(kind: string) {
  if (kind === "tools") {
    return <ThemedWrench size={14} uniProps={mutedColorMapping} />;
  }
  if (kind === "reasoning" || kind === "interleaved") {
    return <ThemedBrain size={14} uniProps={mutedColorMapping} />;
  }
  return <ThemedType size={14} uniProps={mutedColorMapping} />;
}

function ModelMetadataSummary({ summary }: { summary: ModelsDevCandidateLike | null }) {
  const { t } = useTranslation();
  if (!summary) {
    return null;
  }
  const contextLabel =
    summary.contextWindowMaxTokens > 0
      ? (formatTokenCount(summary.contextWindowMaxTokens) ?? String(summary.contextWindowMaxTokens))
      : "—";
  const maxOutputLabel =
    typeof summary.maxOutputTokens === "number"
      ? (formatTokenCount(summary.maxOutputTokens) ?? String(summary.maxOutputTokens))
      : "—";
  const inputs = summary.inputModalities ?? [];
  const outputs = summary.outputModalities ?? [];
  const capabilities = summary.capabilities ?? [];
  if (
    summary.contextWindowMaxTokens <= 0 &&
    summary.maxOutputTokens === undefined &&
    inputs.length === 0 &&
    outputs.length === 0 &&
    capabilities.length === 0
  ) {
    return null;
  }

  return (
    <View style={styles.summaryCard} testID="custom-model-metadata-summary">
      <View style={styles.summaryGrid}>
        <View style={styles.summaryCell}>
          <Text style={styles.summaryLabel}>{t("settings.providers.models.contextWindow")}</Text>
          <Text style={styles.summaryValue}>{contextLabel}</Text>
        </View>
        <View style={styles.summaryCell}>
          <Text style={styles.summaryLabel}>{t("settings.providers.models.maxOutput")}</Text>
          <Text style={styles.summaryValue}>{maxOutputLabel}</Text>
        </View>
      </View>
      {inputs.length > 0 ? (
        <View style={styles.summaryRow}>
          <Text style={styles.summaryLabel}>{t("settings.providers.models.inputTypes")}</Text>
          <View style={styles.iconRow}>
            {inputs.map((item) => (
              <View key={`in-${item}`} style={styles.iconChip} accessibilityLabel={item}>
                {modalityIcon(item)}
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {outputs.length > 0 ? (
        <View style={styles.summaryRow}>
          <Text style={styles.summaryLabel}>{t("settings.providers.models.outputTypes")}</Text>
          <View style={styles.iconRow}>
            {outputs.map((item) => (
              <View key={`out-${item}`} style={styles.iconChip} accessibilityLabel={item}>
                {modalityIcon(item)}
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {capabilities.length > 0 ? (
        <View style={styles.summaryRow}>
          <Text style={styles.summaryLabel}>{t("settings.providers.models.capabilities")}</Text>
          <View style={styles.iconRow}>
            {capabilities.map((item) => (
              <View key={`cap-${item}`} style={styles.capabilityChip}>
                {capabilityIcon(item)}
                <Text style={styles.capabilityText}>{item}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function AutoCompactThresholdSlider({
  value,
  onChange,
  disabled,
}: {
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const trackWidthRef = useRef(0);
  const percent =
    (value - AUTO_COMPACT_THRESHOLD_PERCENT_MIN) /
    (AUTO_COMPACT_THRESHOLD_PERCENT_MAX - AUTO_COMPACT_THRESHOLD_PERCENT_MIN);
  const fillPercent = Math.max(0, Math.min(1, percent));
  const fillStyle = useMemo(
    () => ({ width: `${Math.round(fillPercent * 100)}%` as const }),
    [fillPercent],
  );
  const accessibilityValue = useMemo(
    () => ({
      min: AUTO_COMPACT_THRESHOLD_PERCENT_MIN,
      max: AUTO_COMPACT_THRESHOLD_PERCENT_MAX,
      now: value,
    }),
    [value],
  );

  const handleDecrease = useCallback(() => {
    onChange(clampAutoCompactThresholdPercent(value - 1));
  }, [onChange, value]);

  const handleIncrease = useCallback(() => {
    onChange(clampAutoCompactThresholdPercent(value + 1));
  }, [onChange, value]);

  const handleTrackLayout = useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
    trackWidthRef.current = event.nativeEvent.layout.width;
  }, []);

  const handleTrackPress = useCallback(
    (event: { nativeEvent: { locationX: number } }) => {
      if (disabled || trackWidthRef.current <= 0) {
        return;
      }
      const ratio = Math.max(0, Math.min(1, event.nativeEvent.locationX / trackWidthRef.current));
      const next =
        AUTO_COMPACT_THRESHOLD_PERCENT_MIN +
        ratio * (AUTO_COMPACT_THRESHOLD_PERCENT_MAX - AUTO_COMPACT_THRESHOLD_PERCENT_MIN);
      onChange(clampAutoCompactThresholdPercent(next));
    },
    [disabled, onChange],
  );

  return (
    <View
      style={[styles.sliderRow, disabled ? styles.disabled : null]}
      testID="custom-model-auto-compact-threshold"
    >
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel="Decrease auto-compact threshold"
        disabled={disabled || value <= AUTO_COMPACT_THRESHOLD_PERCENT_MIN}
        onPress={handleDecrease}
        style={styles.sliderStepButton}
        highlightStyle={styles.pressedHighlight}
      >
        <ThemedMinus size={16} uniProps={mutedColorMapping} />
      </PressHighlight>
      <PressHighlight
        accessibilityRole="adjustable"
        accessibilityValue={accessibilityValue}
        disabled={disabled}
        onLayout={handleTrackLayout}
        onPress={handleTrackPress}
        style={styles.sliderTrack}
      >
        <View style={[styles.sliderFill, fillStyle]} />
      </PressHighlight>
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel="Increase auto-compact threshold"
        disabled={disabled || value >= AUTO_COMPACT_THRESHOLD_PERCENT_MAX}
        onPress={handleIncrease}
        style={styles.sliderStepButton}
        highlightStyle={styles.pressedHighlight}
      >
        <ThemedPlus size={16} uniProps={mutedColorMapping} />
      </PressHighlight>
    </View>
  );
}

// Form has progressive disclosure branches for lookup/source/manual values.
// eslint-disable-next-line complexity -- multi-case custom model form UI
function CustomModelFormSheet({
  serverId,
  provider,
  additionalModels,
  visible,
  mode,
  onClose,
  onSaved,
}: {
  serverId: string;
  provider: string;
  additionalModels: ProviderProfileModel[];
  visible: boolean;
  mode: CustomModelFormMode;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const { config, patchConfig } = useDaemonConfig(serverId);
  const [modelId, setModelId] = useState("");
  const [label, setLabel] = useState("");
  const [contextWindow, setContextWindow] = useState("");
  const [maxOutput, setMaxOutput] = useState("");
  const [autoCompactThresholdPercent, setAutoCompactThresholdPercent] = useState(
    AUTO_COMPACT_THRESHOLD_PERCENT_DEFAULT,
  );
  const [sourceId, setSourceId] = useState(CUSTOM_MODEL_METADATA_SOURCE_ID);
  const [candidates, setCandidates] = useState<ModelsDevCandidateLike[]>([]);
  const [summary, setSummary] = useState<ModelsDevCandidateLike | null>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  // Bumped whenever a lookup/source pick writes values into the fields, so the
  // uncontrolled inputs below refresh. Their resetKeys are otherwise constant
  // while the sheet is open and programmatic fills would never appear.
  const [autofillEpoch, setAutofillEpoch] = useState(0);
  const sourceAnchorRef = useRef<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lookupHint, setLookupHint] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const lastAutofilledRef = useRef(createEmptyAutofillSnapshot());
  const lookupRequestIdRef = useRef(0);
  const blurLookupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPendingBlurLookup = useCallback(() => {
    if (blurLookupTimerRef.current !== null) {
      clearTimeout(blurLookupTimerRef.current);
      blurLookupTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingBlurLookup, [cancelPendingBlurLookup]);

  const isEdit = mode.kind === "edit";
  // The auto-compact threshold only takes effect for Claude-backed providers
  // (it maps to CLAUDE_CODE_AUTO_COMPACT_WINDOW); other providers ignore it,
  // so showing the slider there suggests a setting that does nothing.
  const providerExtends = (config?.providers?.[provider] as { extends?: unknown } | undefined)
    ?.extends;
  const supportsAutoCompact = provider === "claude" || providerExtends === "claude";
  const originalId = mode.kind === "edit" ? mode.model.id : null;
  const trimmedId = modelId.trim();
  const trimmedLabel = label.trim();
  const parsedContext = parsePositiveTokenInput(contextWindow);
  const parsedMaxOutput = parsePositiveTokenInput(maxOutput);
  const autoCompactWindowTokens =
    typeof parsedContext === "number"
      ? computeAutoCompactWindowTokens(parsedContext, autoCompactThresholdPercent)
      : undefined;
  const autoCompactWindowLabel =
    autoCompactWindowTokens !== undefined
      ? (formatTokenCount(autoCompactWindowTokens) ?? String(autoCompactWindowTokens))
      : null;
  const idConflict =
    trimmedId.length > 0 &&
    additionalModels.some((model) => model.id === trimmedId && model.id !== originalId);
  const canSave =
    trimmedId.length > 0 &&
    !idConflict &&
    parsedContext !== "invalid" &&
    parsedMaxOutput !== "invalid" &&
    !saving;
  const saveLabel = resolveCustomModelSaveLabel(t, { isEdit, saving });

  const sourceOptions = useMemo(() => {
    const customOption = {
      id: CUSTOM_MODEL_METADATA_SOURCE_ID,
      label: t("settings.providers.models.metadataSourceCustom"),
      description: t("settings.providers.models.metadataSourceCustomDescription"),
    };
    return [customOption, ...candidates.map(describeCandidateOption)];
  }, [candidates, t]);

  const selectedSourceOption = useMemo(
    () => sourceOptions.find((option) => option.id === sourceId) ?? sourceOptions[0]!,
    [sourceId, sourceOptions],
  );

  const showSourcePicker = candidates.length > 1;

  useEffect(() => {
    if (!visible) {
      cancelPendingBlurLookup();
      lookupRequestIdRef.current += 1;
      setModelId("");
      setLabel("");
      setContextWindow("");
      setMaxOutput("");
      setAutoCompactThresholdPercent(AUTO_COMPACT_THRESHOLD_PERCENT_DEFAULT);
      setSourceId(CUSTOM_MODEL_METADATA_SOURCE_ID);
      setCandidates([]);
      setSummary(null);
      setSourceOpen(false);
      setError(null);
      setLookupHint(null);
      setLookingUp(false);
      lastAutofilledRef.current = createEmptyAutofillSnapshot();
      setAutofillEpoch(0);
      return;
    }
    const fields = resolveCustomModelFormFields(mode);
    const initialCandidates = mode.kind === "add" ? (mode.candidates ?? []) : [];
    setModelId(fields.modelId);
    setLabel(fields.label);
    setContextWindow(fields.contextWindow);
    setMaxOutput(fields.maxOutput);
    setAutoCompactThresholdPercent(fields.autoCompactThresholdPercent);
    setSourceId(fields.sourceId);
    setSummary(fields.summary);
    setCandidates(initialCandidates);
    setError(null);
    setLookupHint(null);
    lastAutofilledRef.current = initialCandidates.length
      ? {
          label: fields.label,
          contextWindow: fields.contextWindow,
          maxOutput: fields.maxOutput,
        }
      : createEmptyAutofillSnapshot();
  }, [cancelPendingBlurLookup, mode, visible]);

  const applyCandidate = useCallback(
    (candidate: ModelsDevCandidateLike, options?: { forceSource?: boolean }) => {
      const applied = applyCandidateToFields(
        candidate,
        {
          label,
          contextWindow,
          maxOutput,
        },
        lastAutofilledRef.current,
      );
      if (
        applied.next.label !== label ||
        applied.next.contextWindow !== contextWindow ||
        applied.next.maxOutput !== maxOutput
      ) {
        setAutofillEpoch((epoch) => epoch + 1);
      }
      setLabel(applied.next.label);
      setContextWindow(applied.next.contextWindow);
      setMaxOutput(applied.next.maxOutput);
      lastAutofilledRef.current = applied.lastAutofilled;
      setSummary(candidate);
      if (options?.forceSource !== false) {
        setSourceId(candidateSourceId(candidate));
      }
    },
    [contextWindow, label, maxOutput],
  );

  const runModelsDevLookup = useCallback(async () => {
    const query = modelId.trim();
    if (!query || !client) {
      return;
    }

    const requestId = ++lookupRequestIdRef.current;
    setLookingUp(true);
    setLookupHint(t("settings.providers.models.lookingUpModel"));
    try {
      const preferredProviderId = mode.kind === "edit" ? mode.model.modelsDevProviderId : undefined;
      const lookup = await resolveCustomModelLookup({
        client,
        modelId: query,
        preferredProviderId,
      });
      if (requestId !== lookupRequestIdRef.current) {
        return;
      }
      if (lookup.kind === "error") {
        setCandidates([]);
        setSourceId(CUSTOM_MODEL_METADATA_SOURCE_ID);
        setLookupHint(t("settings.providers.models.modelsDevLookupFailed"));
        return;
      }
      if (lookup.kind !== "found" || !lookup.preferred) {
        setCandidates([]);
        setSourceId(CUSTOM_MODEL_METADATA_SOURCE_ID);
        setLookupHint(t("settings.providers.models.modelsDevNotFound"));
        return;
      }

      setCandidates(lookup.candidates);
      applyCandidate(lookup.preferred);
      setLookupHint(
        lookup.candidates.length > 1
          ? t("settings.providers.models.modelsDevChooseSource")
          : t("settings.providers.models.modelsDevAutofilled"),
      );
    } catch {
      if (requestId === lookupRequestIdRef.current) {
        setLookupHint(t("settings.providers.models.modelsDevLookupFailed"));
      }
    } finally {
      if (requestId === lookupRequestIdRef.current) {
        setLookingUp(false);
      }
    }
  }, [applyCandidate, client, mode, modelId, t]);

  const handleModelIdLookup = useCallback(() => {
    cancelPendingBlurLookup();
    void runModelsDevLookup();
  }, [cancelPendingBlurLookup, runModelsDevLookup]);

  const handleModelIdBlur = useCallback(() => {
    cancelPendingBlurLookup();
    // Defer blur lookup past the mousedown -> mouseup -> click sequence so rendering
    // lookup status text above the action row cannot shift the Add/Cancel buttons
    // under a pointer click in progress.
    blurLookupTimerRef.current = setTimeout(() => {
      blurLookupTimerRef.current = null;
      void runModelsDevLookup();
    }, 150);
  }, [cancelPendingBlurLookup, runModelsDevLookup]);

  const openSourcePicker = useCallback(() => {
    setSourceOpen(true);
  }, []);

  const handleSourceSelect = useCallback(
    (nextSourceId: string) => {
      setSourceOpen(false);
      const candidate = resolveSelectedCandidate(nextSourceId, candidates, null);
      if (!candidate) {
        setSourceId(CUSTOM_MODEL_METADATA_SOURCE_ID);
        return;
      }
      applyCandidate(candidate);
    },
    [applyCandidate, candidates],
  );

  const handleSave = useCallback(() => {
    const contextTokens = parsePositiveTokenInput(contextWindow);
    const maxOutputTokens = parsePositiveTokenInput(maxOutput);
    if (!canSave || contextTokens === "invalid" || maxOutputTokens === "invalid") {
      return;
    }
    if (idConflict) {
      setError(t("settings.providers.models.duplicateId"));
      return;
    }

    const nextModel = buildSavedCustomModel({
      id: trimmedId,
      label: trimmedLabel.length > 0 ? trimmedLabel : trimmedId,
      contextTokens: contextTokens === undefined ? undefined : contextTokens,
      maxOutputTokens: maxOutputTokens === undefined ? undefined : maxOutputTokens,
      autoCompactThresholdPercent: supportsAutoCompact ? autoCompactThresholdPercent : undefined,
      sourceId,
      selectedCandidate: resolveSelectedCandidate(sourceId, candidates, summary),
    });
    const nextModels = buildCustomModelList(additionalModels, nextModel, originalId);

    cancelPendingBlurLookup();
    lookupRequestIdRef.current += 1;
    setLookingUp(false);
    setError(null);
    setSaving(true);
    void patchConfig({
      providers: {
        [provider]: {
          additionalModels: nextModels,
        },
      },
    })
      .then(() => {
        void onSaved().catch(() => undefined);
        onClose();
        return undefined;
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : t("settings.providers.models.failedToSave"));
      })
      .finally(() => setSaving(false));
  }, [
    additionalModels,
    autoCompactThresholdPercent,
    canSave,
    cancelPendingBlurLookup,
    candidates,
    contextWindow,
    idConflict,
    maxOutput,
    onClose,
    onSaved,
    originalId,
    patchConfig,
    provider,
    sourceId,
    summary,
    supportsAutoCompact,
    t,
    trimmedId,
    trimmedLabel,
  ]);

  const header = useMemo<SheetHeader>(
    () => ({
      title: isEdit
        ? t("settings.providers.models.editCustomTitle")
        : t("settings.providers.models.addCustomTitle"),
    }),
    [isEdit, t],
  );

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      desktopMaxWidth={480}
      snapPoints={ADD_SNAP_POINTS}
      testID={isEdit ? "edit-custom-model-sheet" : "add-custom-model-sheet"}
    >
      <View style={styles.formGroup}>
        <Text style={styles.formLabel}>{t("settings.providers.models.modelId")}</Text>
        <FormTextInput
          initialValue={modelId}
          resetKey={`custom-model-id-${visible}-${originalId ?? "add"}`}
          onChangeText={setModelId}
          onFocus={cancelPendingBlurLookup}
          onBlur={handleModelIdBlur}
          onSubmitEditing={handleModelIdLookup}
          placeholder={t("settings.providers.models.modelIdPlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="next"
          style={styles.formInput}
        />

        <Text style={styles.formLabel}>{t("settings.providers.models.label")}</Text>
        <FormTextInput
          initialValue={label}
          resetKey={`custom-model-label-${visible}-${originalId ?? "add"}-${autofillEpoch}`}
          onChangeText={setLabel}
          placeholder={t("settings.providers.models.labelPlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.formInput}
        />

        {lookingUp || lookupHint ? (
          <Text style={styles.descriptionInline}>{lookupHint}</Text>
        ) : null}

        {showSourcePicker ? (
          <>
            <Text style={styles.formLabel}>{t("settings.providers.models.metadataSource")}</Text>
            <Text style={styles.descriptionInline}>
              {t("settings.providers.models.metadataSourceHint")}
            </Text>
            <View ref={sourceAnchorRef} collapsable={false}>
              <PressHighlight
                onPress={openSourcePicker}
                style={styles.sourceTrigger}
                highlightStyle={styles.pressedHighlight}
                testID="custom-model-metadata-source"
              >
                <View style={styles.sourceTriggerText}>
                  <Text style={styles.sourceTriggerLabel} numberOfLines={1}>
                    {selectedSourceOption.label}
                  </Text>
                  {selectedSourceOption.description ? (
                    <Text style={styles.descriptionInline} numberOfLines={1}>
                      {selectedSourceOption.description}
                    </Text>
                  ) : null}
                </View>
                <ThemedChevronDown size={16} uniProps={mutedColorMapping} />
              </PressHighlight>
            </View>
            <Combobox
              options={sourceOptions}
              value={sourceId}
              onSelect={handleSourceSelect}
              searchable
              searchPlaceholder={t("settings.providers.models.metadataSourceSearch")}
              emptyText={t("settings.providers.models.metadataSourceEmpty")}
              title={t("settings.providers.models.metadataSource")}
              open={sourceOpen}
              onOpenChange={setSourceOpen}
              anchorRef={sourceAnchorRef}
              desktopPlacement="bottom-start"
              desktopMinWidth={360}
            />
          </>
        ) : null}

        <ModelMetadataSummary summary={summary} />

        <Text style={styles.formLabel}>{t("settings.providers.models.contextWindow")}</Text>
        <Text style={styles.descriptionInline}>
          {t("settings.providers.models.contextWindowHint")}
        </Text>
        <FormTextInput
          initialValue={contextWindow}
          resetKey={`custom-model-window-${visible}-${originalId ?? "add"}-${autofillEpoch}`}
          onChangeText={setContextWindow}
          placeholder={t("settings.providers.models.contextWindowPlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="number-pad"
          style={styles.formInput}
        />
        {parsedContext === "invalid" ? (
          <Text style={styles.errorText}>
            {t("settings.providers.models.contextWindowInvalid")}
          </Text>
        ) : null}

        {supportsAutoCompact ? (
          <>
            <Text style={styles.formLabel}>
              {t("settings.providers.models.autoCompactThreshold")}
            </Text>
            <Text style={styles.descriptionInline}>
              {t("settings.providers.models.autoCompactThresholdHint")}
            </Text>
            <AutoCompactThresholdSlider
              value={autoCompactThresholdPercent}
              onChange={setAutoCompactThresholdPercent}
              disabled={parsedContext === "invalid"}
            />
            <Text style={styles.descriptionInline}>
              {autoCompactWindowLabel
                ? t("settings.providers.models.autoCompactThresholdValue", {
                    percent: autoCompactThresholdPercent,
                    tokens: autoCompactWindowLabel,
                  })
                : t("settings.providers.models.autoCompactThresholdNeedsContext", {
                    percent: autoCompactThresholdPercent,
                  })}
            </Text>
          </>
        ) : null}

        <Text style={styles.formLabel}>{t("settings.providers.models.maxOutput")}</Text>
        <Text style={styles.descriptionInline}>{t("settings.providers.models.maxOutputHint")}</Text>
        <FormTextInput
          initialValue={maxOutput}
          resetKey={`custom-model-max-output-${visible}-${originalId ?? "add"}-${autofillEpoch}`}
          onChangeText={setMaxOutput}
          onSubmitEditing={handleSave}
          placeholder={t("settings.providers.models.maxOutputPlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="number-pad"
          returnKeyType="done"
          style={styles.formInput}
        />
        {parsedMaxOutput === "invalid" ? (
          <Text style={styles.errorText}>{t("settings.providers.models.maxOutputInvalid")}</Text>
        ) : null}

        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <View style={styles.formActions}>
          <Button variant="secondary" onPress={onClose} disabled={saving}>
            {t("common.actions.cancel")}
          </Button>
          <Button variant="default" onPress={handleSave} disabled={!canSave} loading={saving}>
            {saveLabel}
          </Button>
        </View>
      </View>
    </AdaptiveModalSheet>
  );
}

const ADD_SNAP_POINTS = ["70%", "92%"];

const styles = StyleSheet.create((theme) => ({
  // The search field sizes itself along a row.
  searchRow: {
    flexDirection: "row",
  },
  // Nine rows and part of a tenth, so a longer list visibly continues.
  discoveredList: {
    maxHeight: 320,
  },
  headerTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  // The facts give way before the button does.
  headerFacts: {
    flexShrink: 1,
  },
  modelRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    gap: theme.spacing[3],
  },
  // A touch-sized hit area; the row's text keeps its rails.
  shownModelRow: {
    minHeight: bySizing({ touch: TOUCH_TARGET, pointer: 0 }),
  },
  shownModelRowWithActions: {
    flexDirection: "row",
    alignItems: "center",
  },
  shownModelCheckboxFlex: {
    flex: 1,
    minWidth: 0,
  },
  shownModelTrailingActions: {
    paddingRight: theme.spacing[4],
  },
  modelTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    flexShrink: 0,
  },
  monoHint: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.code,
    color: theme.colors.foregroundMuted,
    flexShrink: 0,
  },
  descriptionInline: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  customModelText: {
    flexShrink: 1,
    minWidth: 0,
  },
  modelRowFiller: {
    flex: 1,
  },
  modelRowActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  capacityWarningButton: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  capacityWarningButtonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm * 1.4,
  },
  disabled: {
    opacity: 0.5,
  },
  pressedHighlight: {
    backgroundColor: theme.colors.surface3,
  },
  formGroup: {
    gap: theme.spacing[3],
  },
  formLabel: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  formInput: {
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
    color: theme.colors.foreground,
    borderWidth: 1,
    borderColor: theme.colors.border,
    fontSize: theme.fontSize.base,
  },
  errorText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.destructive,
  },
  formActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: theme.spacing[2],
  },
  sliderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  sliderStepButton: {
    width: 32,
    height: 32,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  sliderTrack: {
    flex: 1,
    height: 10,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
    overflow: "hidden",
    justifyContent: "center",
  },
  sliderFill: {
    height: "100%",
    backgroundColor: theme.colors.primary,
  },
  sourceTrigger: {
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface0,
  },
  sourceTriggerText: {
    flex: 1,
    gap: 2,
  },
  sourceTriggerLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  summaryCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface0,
  },
  summaryGrid: {
    flexDirection: "row",
    gap: theme.spacing[3],
  },
  summaryCell: {
    flex: 1,
    gap: 2,
  },
  summaryRow: {
    gap: theme.spacing[1],
  },
  summaryLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    textTransform: "uppercase",
  },
  summaryValue: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  iconRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[1],
    alignItems: "center",
  },
  iconChip: {
    width: 24,
    height: 24,
    borderRadius: theme.borderRadius.sm,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface1,
  },
  capabilityChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderRadius: theme.borderRadius.sm,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 2,
    backgroundColor: theme.colors.surface1,
  },
  capabilityText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));
