import type { ComponentType } from "react";
import { Text, View, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PressHighlight } from "@/components/ui/press-highlight";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ICON_SIZE, type Theme } from "@/styles/theme";

const mutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const foregroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });

type TurnActionButtonProps = {
  /** A `withUnistyles` icon. */
  icon: ComponentType<{ size: number; uniProps: typeof mutedMapping }>;
  label: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
} & ({ kind?: "action"; onPress: () => void } | { kind: "menu"; onPress?: never });

/**
 * An icon action in a message's action row. It has the frame and hover of the row's Copy, Fork and
 * Turn stats buttons, so the glyphs share one line and one spacing. `menu` opens the
 * `DropdownMenu` around it.
 */
export function TurnActionButton({
  icon: Icon,
  label,
  testID,
  style,
  kind = "action",
  onPress,
}: TurnActionButtonProps) {
  const renderIcon = ({ hovered, open }: { hovered?: boolean; open?: boolean }) => (
    <Icon size={ICON_SIZE.sm} uniProps={hovered || open ? foregroundMapping : mutedMapping} />
  );
  const shared = {
    accessibilityRole: "button" as const,
    accessibilityLabel: label,
    hitSlop: 6,
    style: [styles.button, style],
    testID,
  };
  return (
    <Tooltip delayDuration={250} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <View style={styles.slot} collapsable={false}>
          {kind === "menu" ? (
            <DropdownMenuTrigger {...shared}>{renderIcon}</DropdownMenuTrigger>
          ) : (
            <PressHighlight {...shared} onPress={onPress}>
              {renderIcon}
            </PressHighlight>
          )}
        </View>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltipText}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  slot: {
    alignSelf: "center",
  },
  button: {
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
}));
