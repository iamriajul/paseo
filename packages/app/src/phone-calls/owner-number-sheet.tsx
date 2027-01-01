import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { PhoneCallsStatus } from "@getpaseo/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { Alert as InlineAlert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import type { PhoneCallsModel } from "./model";
import { parsePhoneNumber } from "./presentation";

/** The user's own number. Mounted fresh for each opening. */
export function OwnerNumberSheet({
  model,
  status,
  onClose,
}: {
  model: PhoneCallsModel;
  status: PhoneCallsStatus;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(status.ownerNumber ?? "");
  const number = parsePhoneNumber(text);
  const save = useMutation({
    mutationFn: (ownerNumber: string) => model.configure({ ownerNumber }),
    onSuccess: onClose,
  });
  const { mutate } = save;
  const submit = useCallback(() => {
    if (number) mutate(number);
  }, [mutate, number]);
  const header = useMemo<SheetHeader>(() => ({ title: t("phoneCalls.numbers.owner") }), [t]);
  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={onClose}
      desktopMaxWidth={440}
      testID="phone-calls-owner-sheet"
    >
      <View style={styles.stack}>
        <Field label={t("phoneCalls.numbers.owner")} hint={t("phoneCalls.numbers.formatHint")}>
          <FormTextInput
            initialValue={status.ownerNumber ?? ""}
            onChangeText={setText}
            placeholder="+15550111"
            accessibilityLabel={t("phoneCalls.numbers.owner")}
            keyboardType="phone-pad"
            autoCorrect={false}
            testID="phone-calls-owner-input"
          />
        </Field>
        {save.error ? (
          <InlineAlert
            size="sm"
            variant="error"
            title={t("phoneCalls.saveFailed", { message: save.error.message })}
          />
        ) : null}
        <Button
          variant="default"
          onPress={submit}
          loading={save.isPending}
          disabled={!number || save.isPending}
          testID="phone-calls-owner-save"
        >
          {t("common.actions.save")}
        </Button>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing[4] },
}));
