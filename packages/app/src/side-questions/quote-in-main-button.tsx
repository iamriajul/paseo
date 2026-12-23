import { memo } from "react";
import { useTranslation } from "react-i18next";
import CornerUpLeft from "lucide-react-native/icons/corner-up-left";
import { withUnistyles } from "react-native-unistyles";
import { TurnActionButton } from "@/components/turn-action-button";

const ThemedReturn = withUnistyles(CornerUpLeft);

/** Brings a side question's answer back to the main chat as a quote. Nothing reaches it otherwise. */
export const QuoteInMainChatButton = memo(function QuoteInMainChatButton({
  onPress,
}: {
  onPress: () => void;
}) {
  const { t } = useTranslation();
  return (
    <TurnActionButton
      icon={ThemedReturn}
      label={t("quotes.quoteInMainChat")}
      onPress={onPress}
      testID="turn-quote-in-main-chat"
    />
  );
});
