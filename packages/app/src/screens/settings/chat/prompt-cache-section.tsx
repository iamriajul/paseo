import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@/components/settings";
import { formatTokenCount } from "@/components/context-window-meter.utils";
import {
  PROMPT_CACHE_CAP_WARNING_MINUTES,
  useAppSettings,
  type PromptCacheCapWarningMinutes,
} from "@/hooks/use-settings";
import {
  COLD_SEND_MIN_TOKENS,
  COLD_SEND_QUESTIONS,
  type ColdSendMinTokens,
  type ColdSendQuestion,
} from "@/hooks/use-settings/storage";

type CapWarningValue = `${PromptCacheCapWarningMinutes}`;
type MinTokensValue = `${ColdSendMinTokens}`;

const MIN_TOKENS_OPTIONS = COLD_SEND_MIN_TOKENS.map((tokens) => ({
  value: String(tokens) as MinTokensValue,
  label: formatTokenCount(tokens),
}));

/** Client-side preferences for the Claude prompt-cache surfaces in the composer and insights. */
export function PromptCacheSection() {
  const { t } = useTranslation();
  const { settings, updateSettings } = useAppSettings();

  const capWarningOptions = useMemo(
    () =>
      PROMPT_CACHE_CAP_WARNING_MINUTES.map((minutes) => ({
        value: String(minutes) as CapWarningValue,
        label: t(`settings.general.promptCache.capWarning.options.${minutes}`),
      })),
    [t],
  );
  const changeCapWarning = useCallback(
    (value: CapWarningValue) =>
      void updateSettings({
        promptCacheCapWarningMinutes: Number(value) as PromptCacheCapWarningMinutes,
      }),
    [updateSettings],
  );

  const changeMoneyStats = useCallback(
    (promptCacheMoneyStats: boolean) => void updateSettings({ promptCacheMoneyStats }),
    [updateSettings],
  );

  const questionOptions = useMemo(
    () =>
      COLD_SEND_QUESTIONS.map((value) => ({
        value,
        label: t(`settings.general.promptCache.coldSend.options.${value}`),
      })),
    [t],
  );
  const changeQuestion = useCallback(
    (promptCacheColdSendQuestion: ColdSendQuestion) =>
      void updateSettings({ promptCacheColdSendQuestion }),
    [updateSettings],
  );
  const changeMinTokens = useCallback(
    (value: MinTokensValue) =>
      void updateSettings({ promptCacheColdSendMinTokens: Number(value) as ColdSendMinTokens }),
    [updateSettings],
  );

  return (
    <SettingsSection title={t("settings.general.promptCache.title")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("settings.general.promptCache.moneyStats.label")}
          hint={t("settings.general.promptCache.moneyStats.description")}
          value={settings.promptCacheMoneyStats}
          onValueChange={changeMoneyStats}
          testID="settings-prompt-cache-money-stats"
        />
        <SettingsSelect
          label={t("settings.general.promptCache.capWarning.label")}
          hint={t("settings.general.promptCache.capWarning.description")}
          value={String(settings.promptCacheCapWarningMinutes) as CapWarningValue}
          options={capWarningOptions}
          onValueChange={changeCapWarning}
          testID="settings-prompt-cache-cap-warning"
        />
        <SettingsSelect
          label={t("settings.general.promptCache.coldSend.label")}
          hint={t(
            `settings.general.promptCache.coldSend.hints.${settings.promptCacheColdSendQuestion}`,
          )}
          value={settings.promptCacheColdSendQuestion}
          options={questionOptions}
          onValueChange={changeQuestion}
          testID="settings-prompt-cache-cold-send"
        />
        {settings.promptCacheColdSendQuestion === "smart" ? (
          <SettingsSelect
            label={t("settings.general.promptCache.coldSendMinTokens.label")}
            hint={t("settings.general.promptCache.coldSendMinTokens.description")}
            value={String(settings.promptCacheColdSendMinTokens) as MinTokensValue}
            options={MIN_TOKENS_OPTIONS}
            onValueChange={changeMinTokens}
            testID="settings-prompt-cache-cold-send-min-tokens"
          />
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}
