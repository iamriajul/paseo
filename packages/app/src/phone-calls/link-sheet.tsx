import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import * as QRCode from "qrcode";
import { useTranslation } from "react-i18next";
import { SvgXml } from "react-native-svg";
import { StyleSheet } from "react-native-unistyles";
import type { PhoneCallsLinkMethod, PhoneCallsStatus } from "@getpaseo/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Alert as InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useFetchQuery } from "@/data/query";
import type { PhoneCallsModel } from "./model";
import { parsePhoneNumber } from "./presentation";

type Method = PhoneCallsLinkMethod["method"];

/**
 * Links the spare number. A QR code needs a second screen, so a phone starts with the code to
 * type. Mounted fresh for each opening.
 */
export function LinkSheet({
  model,
  status,
  onClose,
}: {
  model: PhoneCallsModel;
  status: PhoneCallsStatus;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const [method, setMethod] = useState<Method>(isCompact ? "code" : "qr");
  const start = useMutation({
    mutationFn: (request: PhoneCallsLinkMethod) => model.startLink(request),
  });
  const { mutate, reset } = start;
  const { link } = status;
  const isLinked = link.state === "connected";

  const cancel = useCallback(() => {
    model
      .cancelLink()
      .catch((error: unknown) => console.warn("Linking could not be cancelled", error));
  }, [model]);
  const choose = useCallback(
    (next: Method) => {
      setMethod(next);
      reset();
      cancel();
    },
    [cancel, reset],
  );
  const close = useCallback(() => {
    if (!isLinked) cancel();
    onClose();
  }, [cancel, isLinked, onClose]);
  const showQr = useCallback(() => mutate({ method: "qr" }), [mutate]);
  const getCode = useCallback((phone: string) => mutate({ method: "code", phone }), [mutate]);

  const options = useMemo<SegmentedControlOption<Method>[]>(
    () => [
      { value: "qr", label: t("phoneCalls.link.qr"), testID: "phone-calls-link-qr" },
      { value: "code", label: t("phoneCalls.link.code"), testID: "phone-calls-link-code" },
    ],
    [t],
  );
  const header = useMemo<SheetHeader>(() => ({ title: t("phoneCalls.link.title") }), [t]);
  const isBusy = start.isPending || link.state === "starting" || link.state === "connecting";
  const error = start.error?.message ?? link.error;

  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={close}
      desktopMaxWidth={440}
      testID="phone-calls-link-sheet"
    >
      <View style={styles.stack}>
        {isLinked ? (
          <>
            <InlineAlert
              size="sm"
              variant="success"
              title={t("phoneCalls.link.done", { number: link.account ?? "" })}
              description={t("phoneCalls.link.saveContact")}
              testID="phone-calls-linked"
            />
            <Button variant="default" onPress={onClose}>
              {t("common.actions.close")}
            </Button>
          </>
        ) : (
          <>
            <SegmentedControl options={options} value={method} onValueChange={choose} fill />
            {method === "qr" ? (
              <QrLink qr={link.qr} isBusy={isBusy} onStart={showQr} />
            ) : (
              <CodeLink code={link.code} isBusy={isBusy} onStart={getCode} />
            )}
            {error && !isBusy ? (
              <InlineAlert
                size="sm"
                variant="error"
                title={t("phoneCalls.link.error", { message: error })}
              />
            ) : null}
          </>
        )}
      </View>
    </AdaptiveModalSheet>
  );
}

function QrLink({
  qr,
  isBusy,
  onStart,
}: {
  qr: string | undefined;
  isBusy: boolean;
  onStart(): void;
}) {
  const { t } = useTranslation();
  const image = useFetchQuery({
    queryKey: ["phone-calls-link-qr", qr],
    queryFn: () => QRCode.toString(qr ?? "", { type: "svg", errorCorrectionLevel: "L", margin: 1 }),
    enabled: Boolean(qr),
    dataShape: "value",
    immutableWhen: () => true,
  });
  return (
    <>
      <Text style={styles.steps}>{t("phoneCalls.link.qrSteps")}</Text>
      {qr ? (
        <View style={styles.qrTile} testID="phone-calls-qr">
          {image.data ? (
            <SvgXml
              xml={image.data}
              width="100%"
              height="100%"
              accessibilityRole="image"
              accessibilityLabel={t("phoneCalls.link.qr")}
            />
          ) : (
            <LoadingSpinner size="small" color={styles.spinnerColor.color} />
          )}
        </View>
      ) : (
        <Button
          variant="default"
          onPress={onStart}
          loading={isBusy}
          disabled={isBusy}
          testID="phone-calls-qr-start"
        >
          {t("phoneCalls.link.qrStart")}
        </Button>
      )}
    </>
  );
}

function CodeLink({
  code,
  isBusy,
  onStart,
}: {
  code: string | undefined;
  isBusy: boolean;
  onStart(phone: string): void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const number = parsePhoneNumber(text);
  const submit = useCallback(() => {
    if (number) onStart(number);
  }, [number, onStart]);
  if (code) {
    return (
      <>
        <Text style={styles.steps}>{t("phoneCalls.link.codeSteps")}</Text>
        <Text selectable style={styles.code} testID="phone-calls-code">
          {code}
        </Text>
      </>
    );
  }
  return (
    <>
      <Field label={t("phoneCalls.link.spareNumber")} hint={t("phoneCalls.numbers.formatHint")}>
        <FormTextInput
          initialValue=""
          onChangeText={setText}
          placeholder="+15550100"
          accessibilityLabel={t("phoneCalls.link.spareNumber")}
          keyboardType="phone-pad"
          autoCorrect={false}
          testID="phone-calls-spare-input"
        />
      </Field>
      <Button
        variant="default"
        onPress={submit}
        loading={isBusy}
        disabled={!number || isBusy}
        testID="phone-calls-code-start"
      >
        {t("phoneCalls.link.codeStart")}
      </Button>
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing[4] },
  steps: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: theme.fontSize.sm * 1.5,
  },
  // White in every theme: cameras need the contrast.
  qrTile: {
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
    width: 260,
    maxWidth: "100%",
    aspectRatio: 1,
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.xl,
    backgroundColor: theme.colors.palette.white,
  },
  code: {
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xl,
    letterSpacing: 2,
    textAlign: "center",
  },
  spinnerColor: { color: theme.colors.foregroundMuted },
}));
