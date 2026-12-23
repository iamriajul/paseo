import { memo } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { useTranslation } from "react-i18next";
import Quote from "lucide-react-native/icons/quote";
import { withUnistyles } from "react-native-unistyles";
import { TurnActionButton } from "@/components/turn-action-button";

const ThemedQuote = withUnistyles(Quote);

interface TurnQuoteButtonProps {
  onPress: () => void;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

/** The footer and message-action button that quotes a whole message into the composer. */
export const TurnQuoteButton = memo(function TurnQuoteButton({
  onPress,
  testID = "turn-quote-button",
  style,
}: TurnQuoteButtonProps) {
  const { t } = useTranslation();
  return (
    <TurnActionButton
      icon={ThemedQuote}
      label={t("quotes.quoteMessage")}
      onPress={onPress}
      testID={testID}
      style={style}
    />
  );
});
