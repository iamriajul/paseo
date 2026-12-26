import React, { memo, useCallback, useMemo, type ReactElement } from "react";
import { Text, View, type AccessibilityActionEvent } from "react-native";
import Minus from "lucide-react-native/icons/minus";
import Plus from "lucide-react-native/icons/plus";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { formatTokenCount } from "@/components/context-window-meter.utils";
import type { Theme } from "@/styles/theme";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { PressHighlight } from "@/components/ui/press-highlight";

const ThemedMinus = withUnistyles(Minus);
const ThemedPlus = withUnistyles(Plus);
const iconColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const ACCESSIBILITY_ACTIONS = [{ name: "increment" }, { name: "decrement" }] as const;

const SliderStep = memo(function SliderStep({
  step,
  on,
  onSelect,
  testID,
}: {
  step: number;
  on: boolean;
  onSelect: (step: number) => void;
  testID: string;
}): ReactElement {
  const press = useCallback(() => onSelect(step), [onSelect, step]);
  return (
    <PressHighlight
      onPress={press}
      style={styles.stepHit}
      accessibilityElementsHidden
      importantForAccessibility="no"
      testID={testID}
    >
      <View style={[styles.step, on ? styles.stepOn : styles.stepOff]} />
    </PressHighlight>
  );
});

interface StepSliderProps {
  label: string;
  /** The chosen value in words, on the label's row. */
  valueText: string;
  accessibilityLabel: string;
  decreaseLabel: string;
  increaseLabel: string;
  /** The chosen step, from 1. */
  value: number;
  max: number;
  onChange: (value: number) => void;
  testID: string;
}

/**
 * A setting with a few steps, from 1 to `max`. A row of steps, so each value is one tap and the
 * range reads at a glance; the buttons and the screen reader's adjust actions move it by one.
 */
const StepSlider = memo(function StepSlider({
  label,
  valueText,
  accessibilityLabel,
  decreaseLabel,
  increaseLabel,
  value,
  max,
  onChange,
  testID,
}: StepSliderProps): ReactElement {
  const set = useCallback(
    (next: number) => {
      const clamped = Math.min(max, Math.max(1, next));
      if (clamped !== value) onChange(clamped);
    },
    [max, onChange, value],
  );
  const decrease = useCallback(() => set(value - 1), [set, value]);
  const increase = useCallback(() => set(value + 1), [set, value]);
  const onAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === "increment") increase();
      if (event.nativeEvent.actionName === "decrement") decrease();
    },
    [decrease, increase],
  );
  const steps = Array.from({ length: max }, (_, index) => index + 1);
  const accessibilityValue = useMemo(
    () => ({ min: 1, max, now: value, text: valueText }),
    [max, value, valueText],
  );

  return (
    <View style={styles.block} testID={`${testID}-slider`}>
      <View style={styles.header}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.value} testID={`${testID}-slider-value`}>
          {valueText}
        </Text>
      </View>
      <View style={styles.row}>
        <ToolbarButton
          label={decreaseLabel}
          compact
          disabled={value <= 1}
          onPress={decrease}
          testID={`${testID}-decrease`}
        >
          <ThemedMinus size={14} uniProps={iconColorMapping} />
        </ToolbarButton>
        <View
          style={styles.track}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={accessibilityLabel}
          accessibilityValue={accessibilityValue}
          accessibilityActions={ACCESSIBILITY_ACTIONS}
          onAccessibilityAction={onAccessibilityAction}
        >
          {steps.map((step) => (
            <SliderStep
              key={step}
              step={step}
              on={step <= value}
              onSelect={set}
              testID={`${testID}-step-${step}`}
            />
          ))}
        </View>
        <ToolbarButton
          label={increaseLabel}
          compact
          disabled={value >= max}
          onPress={increase}
          testID={`${testID}-increase`}
        >
          <ThemedPlus size={14} uniProps={iconColorMapping} />
        </ToolbarButton>
      </View>
    </View>
  );
});

/** The agent's warm-up cap per idle stretch, from 1 to the window's maximum: a step per warm-up. */
export function WarmUpCapSlider({
  value,
  max,
  coversText,
  onChange,
}: {
  value: number;
  max: number;
  /** How long the chosen cap keeps an idle agent warm, such as "40m". */
  coversText: string;
  onChange: (value: number) => void;
}): ReactElement {
  return (
    <StepSlider
      label="Cap per idle stretch"
      valueText={`${value} of ${max} · covers ${coversText}`}
      accessibilityLabel="Warm-ups per idle stretch"
      decreaseLabel="Fewer warm-ups"
      increaseLabel="More warm-ups"
      value={value}
      max={max}
      onChange={onChange}
      testID="prompt-cache-cap"
    />
  );
}

/** Context sizes offered for the idle-cap compaction, here and in the host settings. */
export const AUTO_COMPACT_MIN_TOKENS_STEPS = [
  100_000, 150_000, 200_000, 300_000, 400_000, 500_000, 700_000,
] as const;

/** The context size from which this agent compacts at the cap instead of expiring. */
export function AutoCompactSizeSlider({
  minTokens,
  onChange,
}: {
  minTokens: number;
  onChange: (minTokens: number) => void;
}): ReactElement {
  const { t } = useTranslation();
  // A size set by hand between two steps sits on the step below it.
  const step = Math.max(
    1,
    AUTO_COMPACT_MIN_TOKENS_STEPS.filter((tokens) => tokens <= minTokens).length,
  );
  const change = useCallback(
    (next: number) => {
      const tokens = AUTO_COMPACT_MIN_TOKENS_STEPS[next - 1];
      if (tokens !== undefined) onChange(tokens);
    },
    [onChange],
  );
  return (
    <StepSlider
      label={t("promptCache.compactSize.label")}
      valueText={t("promptCache.compactSize.value", { size: formatTokenCount(minTokens) })}
      accessibilityLabel={t("promptCache.compactSize.accessibilityLabel")}
      decreaseLabel={t("promptCache.compactSize.decrease")}
      increaseLabel={t("promptCache.compactSize.increase")}
      value={step}
      max={AUTO_COMPACT_MIN_TOKENS_STEPS.length}
      onChange={change}
      testID="prompt-cache-compact-size"
    />
  );
}

const styles = StyleSheet.create((theme: Theme) => ({
  block: {
    gap: theme.spacing[1],
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  label: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  value: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  track: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  stepHit: {
    flex: 1,
    height: 24,
    justifyContent: "center",
  },
  step: {
    height: 6,
    borderRadius: 2,
  },
  // The control colour, as on the Warm-up switch above it. The warning colour belongs to the
  // countdown and its cap bar, and a slider in it read as a second countdown.
  stepOn: {
    backgroundColor: theme.colors.accent,
  },
  stepOff: {
    backgroundColor: theme.colors.surface3,
  },
}));
