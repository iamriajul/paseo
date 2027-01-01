import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { PhoneCallsConfigPatch, PhoneCallsStatus } from "@getpaseo/protocol/messages";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsRowMenu,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@/components/settings";
import { Alert as InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { confirmDialog } from "@/utils/confirm-dialog";
import { getDeviceTimeZone } from "@/utils/device-timezone";
import { AllowedAgentsSection } from "./allowed-agents-section";
import { phoneCallsModelFor, usePhoneCalls } from "./host";
import { LinkSheet } from "./link-sheet";
import type { PhoneCallsModel } from "./model";
import { OwnerNumberSheet } from "./owner-number-sheet";
import {
  clockTimeOptions,
  DAILY_LIMIT_CHOICES,
  describeCall,
  findMissingSetup,
  numberOptions,
  RING_CHOICES,
} from "./presentation";

interface SectionProps {
  model: PhoneCallsModel;
  status: PhoneCallsStatus;
}

/** Settings → Calls for one host: whether, when and for whom agents may ring the user. */
export function PhoneCallsSettings({
  serverId,
  model,
}: {
  serverId: string;
  model?: PhoneCallsModel;
}) {
  const { t } = useTranslation();
  const resolvedModel = model ?? phoneCallsModelFor(serverId);
  const state = usePhoneCalls(resolvedModel);

  switch (state.kind) {
    case "offline":
    case "unsupported":
      return <UnavailableCard hint={t(`phoneCalls.${state.kind}`)} />;
    case "error":
      return (
        <InlineAlert
          size="sm"
          variant="error"
          title={t("phoneCalls.loadFailed", { message: state.message })}
        />
      );
    case "loading":
      return (
        <View style={styles.loading}>
          <LoadingSpinner size="large" color={styles.spinnerColor.color} />
        </View>
      );
  }
  const { status } = state;
  if (!status.supported) return <UnavailableCard hint={t("phoneCalls.wrongComputer")} />;
  return (
    <View>
      <CallsSection model={resolvedModel} status={status} />
      <NumbersSection model={resolvedModel} status={status} />
      <AllowedAgentsSection serverId={serverId} model={resolvedModel} status={status} />
      <LimitsSection model={resolvedModel} status={status} />
      <RecentCallsSection status={status} />
    </View>
  );
}

function UnavailableCard({ hint }: { hint: string }) {
  return (
    <SettingsCard>
      <SettingsRow hint={hint} testID="phone-calls-unavailable" />
    </SettingsCard>
  );
}

function useConfigure(model: PhoneCallsModel) {
  return useMutation({ mutationFn: (patch: PhoneCallsConfigPatch) => model.configure(patch) });
}

function CallsSection({ model, status }: SectionProps) {
  const { t } = useTranslation();
  const { mutate, error, isPending, variables } = useConfigure(model);
  const setEnabled = useCallback(
    (enabled: boolean) => mutate({ enabled, timeZone: getDeviceTimeZone() }),
    [mutate],
  );
  return (
    <SettingsSection title={t("phoneCalls.title")}>
      <View style={styles.stack}>
        {status.voiceReady ? null : (
          <InlineAlert size="sm" variant="warning" title={t("phoneCalls.voiceMissing")} />
        )}
        <SettingsCard>
          <SettingsSwitch
            label={t("phoneCalls.enable")}
            hint={t("phoneCalls.enableHint")}
            value={(isPending ? variables?.enabled : undefined) ?? status.enabled}
            onValueChange={isPending ? undefined : setEnabled}
            error={error ? t("phoneCalls.saveFailed", { message: error.message }) : undefined}
            testID="phone-calls-enabled"
          />
        </SettingsCard>
      </View>
    </SettingsSection>
  );
}

function NumbersSection({ model, status }: SectionProps) {
  const { t } = useTranslation();
  const [isLinking, setIsLinking] = useState(false);
  const [isEditingNumber, setIsEditingNumber] = useState(false);
  const openLink = useCallback(() => setIsLinking(true), []);
  const closeLink = useCallback(() => setIsLinking(false), []);
  const openNumber = useCallback(() => setIsEditingNumber(true), []);
  const closeNumber = useCallback(() => setIsEditingNumber(false), []);
  return (
    <SettingsSection title={t("phoneCalls.numbers.section")}>
      <View style={styles.stack}>
        <InlineAlert
          size="sm"
          variant="warning"
          title={t("phoneCalls.numbers.spareTitle")}
          description={t("phoneCalls.numbers.spareDescription")}
        />
        <SettingsCard>
          <LinkRow model={model} status={status} onLink={openLink} />
          <SettingsAction
            label={t("phoneCalls.numbers.owner")}
            hint={status.ownerNumber ?? t("phoneCalls.numbers.ownerHint")}
            actionLabel={t(
              status.ownerNumber ? "phoneCalls.numbers.change" : "phoneCalls.numbers.add",
            )}
            onPress={openNumber}
            testID="phone-calls-owner"
          />
          <TestCallRow model={model} status={status} />
        </SettingsCard>
      </View>
      {isLinking ? <LinkSheet model={model} status={status} onClose={closeLink} /> : null}
      {isEditingNumber ? (
        <OwnerNumberSheet model={model} status={status} onClose={closeNumber} />
      ) : null}
    </SettingsSection>
  );
}

function LinkRow({ model, status, onLink }: SectionProps & { onLink(): void }) {
  const { t } = useTranslation();
  const { link } = status;
  const unlink = useMutation({ mutationFn: () => model.unlink() });
  const { mutate } = unlink;
  const confirmUnlink = useCallback(async () => {
    const confirmed = await confirmDialog({
      title: t("phoneCalls.link.unlinkTitle"),
      message: t("phoneCalls.link.unlinkMessage"),
      confirmLabel: t("phoneCalls.link.unlink"),
      cancelLabel: t("common.actions.cancel"),
      destructive: true,
    });
    if (confirmed) mutate();
  }, [mutate, t]);
  const onUnlink = useCallback(() => void confirmUnlink(), [confirmUnlink]);

  const isLinked = link.state === "connected" || link.account !== undefined;
  const isBusy = link.state === "starting" || link.state === "connecting";
  const hint = useMemo(() => {
    if (link.state === "connected") {
      return `${t("phoneCalls.link.connected")}. ${t("phoneCalls.link.saveContact")}`;
    }
    if (link.state === "logged_out") return t("phoneCalls.link.loggedOut");
    if (link.state === "failed") return t("phoneCalls.link.failed");
    if (isBusy) return t("phoneCalls.link.connecting");
    return t("phoneCalls.link.hint");
  }, [isBusy, link.state, t]);
  // What goes wrong while linking shows in the sheet, which covers this row.
  const error = unlink.error?.message ?? link.error;
  return (
    <SettingsRow
      label={link.account ?? t("phoneCalls.link.label")}
      hint={hint}
      hintStatus={isBusy ? "busy" : undefined}
      error={error}
      testID="phone-calls-link"
    >
      {isLinked || isBusy || link.state === "failed" ? (
        <SettingsRowMenu
          label={t("phoneCalls.link.actions")}
          disabled={unlink.isPending}
          testID="phone-calls-link-menu"
        >
          <DropdownMenuItem onSelect={onUnlink} testID="phone-calls-unlink">
            {t("phoneCalls.link.unlink")}
          </DropdownMenuItem>
        </SettingsRowMenu>
      ) : (
        <Button variant="outline" onPress={onLink} testID="phone-calls-link-start">
          {t("phoneCalls.link.start")}
        </Button>
      )}
    </SettingsRow>
  );
}

function TestCallRow({ model, status }: SectionProps) {
  const { t } = useTranslation();
  const test = useMutation({ mutationFn: () => model.testCall() });
  const { mutate } = test;
  const callNow = useCallback(() => mutate(), [mutate]);
  const missing = findMissingSetup(status);
  const isCalling = status.recent.some(
    (call) => call.state !== "ended" && call.state !== "waiting",
  );
  const [latest] = status.recent;
  const failure = latest?.agentId === null && latest.outcome === "failed" ? latest.detail : null;
  const problem = test.error?.message ?? failure;
  let hint = t("phoneCalls.test.hint");
  if (missing) hint = t(`phoneCalls.test.missing.${missing}`);
  else if (isCalling) hint = t("phoneCalls.test.calling");
  return (
    <SettingsAction
      label={t("phoneCalls.test.label")}
      hint={hint}
      actionLabel={t("phoneCalls.test.action")}
      onPress={callNow}
      disabled={missing !== null || isCalling || test.isPending}
      error={problem ? t("phoneCalls.test.error", { message: problem }) : undefined}
      testID="phone-calls-test"
    />
  );
}

function LimitsSection({ model, status }: SectionProps) {
  const { t } = useTranslation();
  const { mutate, error } = useConfigure(model);
  const { quietHours } = status;
  const setQuietHours = useCallback(
    (change: Partial<PhoneCallsStatus["quietHours"]>) =>
      mutate({ quietHours: { ...quietHours, ...change }, timeZone: getDeviceTimeZone() }),
    [mutate, quietHours],
  );
  const setQuietEnabled = useCallback(
    (enabled: boolean) => setQuietHours({ enabled }),
    [setQuietHours],
  );
  const setStart = useCallback((start: string) => setQuietHours({ start }), [setQuietHours]);
  const setEnd = useCallback((end: string) => setQuietHours({ end }), [setQuietHours]);
  const setDailyLimit = useCallback(
    (limit: string) => mutate({ dailyLimit: Number(limit) }),
    [mutate],
  );
  const setRingSeconds = useCallback(
    (seconds: string) => mutate({ ringSeconds: Number(seconds) }),
    [mutate],
  );
  const startOptions = useMemo(() => clockTimeOptions(quietHours.start), [quietHours.start]);
  const endOptions = useMemo(() => clockTimeOptions(quietHours.end), [quietHours.end]);
  const limitOptions = useMemo(
    () => numberOptions(DAILY_LIMIT_CHOICES, status.dailyLimit, String),
    [status.dailyLimit],
  );
  const ringOptions = useMemo(
    () =>
      numberOptions(RING_CHOICES, status.ringSeconds, (seconds) =>
        t("phoneCalls.limits.seconds", { seconds }),
      ),
    [status.ringSeconds, t],
  );
  return (
    <SettingsSection title={t("phoneCalls.limits.section")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("phoneCalls.limits.quiet")}
          hint={t("phoneCalls.limits.quietHint", { timeZone: status.timeZone })}
          value={quietHours.enabled}
          onValueChange={setQuietEnabled}
          error={error ? t("phoneCalls.saveFailed", { message: error.message }) : undefined}
          testID="phone-calls-quiet"
        />
        {quietHours.enabled ? (
          <SettingsSelect
            label={t("phoneCalls.limits.from")}
            value={quietHours.start}
            options={startOptions}
            onValueChange={setStart}
            testID="phone-calls-quiet-start"
          />
        ) : null}
        {quietHours.enabled ? (
          <SettingsSelect
            label={t("phoneCalls.limits.to")}
            value={quietHours.end}
            options={endOptions}
            onValueChange={setEnd}
            testID="phone-calls-quiet-end"
          />
        ) : null}
        <SettingsSelect
          label={t("phoneCalls.limits.daily")}
          hint={t("phoneCalls.limits.today", { calls: status.callsToday })}
          value={String(status.dailyLimit)}
          options={limitOptions}
          onValueChange={setDailyLimit}
          testID="phone-calls-daily-limit"
        />
        <SettingsSelect
          label={t("phoneCalls.limits.ring")}
          value={String(status.ringSeconds)}
          options={ringOptions}
          onValueChange={setRingSeconds}
          testID="phone-calls-ring"
        />
      </SettingsCard>
    </SettingsSection>
  );
}

function RecentCallsSection({ status }: { status: PhoneCallsStatus }) {
  const { t } = useTranslation();
  return (
    <SettingsSection title={t("phoneCalls.recent.section")}>
      <SettingsCard testID="phone-calls-recent">
        {status.recent.length === 0 ? (
          <SettingsRow hint={t("phoneCalls.recent.none")} />
        ) : (
          status.recent.map((call) => (
            <SettingsRow
              key={call.id}
              label={call.agentId === null ? t("phoneCalls.test.label") : call.title}
              hint={describeCall(call, t)}
              error={call.outcome === "failed" ? (call.detail ?? undefined) : undefined}
            />
          ))
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing[3] },
  loading: { paddingVertical: theme.spacing[8], alignItems: "center" },
  spinnerColor: { color: theme.colors.foregroundMuted },
}));
