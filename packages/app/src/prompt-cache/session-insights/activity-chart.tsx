import React, { memo, useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { SessionInsights, SessionInsightsSlot } from "@getpaseo/protocol/session-insights";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { Theme } from "@/styles/theme";
import { formatUsdEstimate } from "../prompt-cache-cost";
import { formatAxisTime, formatLength, formatSpan, formatTokens } from "./format";
import { actionCount, type AxisBar, type AxisLane } from "./time-axis";

const ACTION_KINDS = ["commands", "edits", "reads", "other"] as const;

/** Drawn from the top down, so commands sit on the baseline where bars compare best. */
const STACK_ORDER = ["other", "reads", "edits", "commands"] as const;

type MarkKey = "messages" | "misses" | "warmUps" | "compactions";

/** One row of marks per thing that happens now and then; a row with nothing in it is left out. */
const MARK_ROWS: readonly MarkKey[] = ["compactions", "misses", "warmUps", "messages"];

function percent(share: number): `${number}%` {
  return `${Math.round(share * 1000) / 10}%`;
}

/** Tiny values stay a visible sliver: a bar that rounds to nothing reads as nothing happened. */
function barHeight(value: number, max: number): `${number}%` {
  return value <= 0 || max <= 0 ? "0%" : percent(Math.max(value / max, 0.03));
}

function Lane({
  label,
  hint,
  height,
  children,
  testID,
}: {
  label: string;
  hint?: string | undefined;
  height: number;
  children: ReactElement[];
  testID: string;
}): ReactElement {
  return (
    <View style={styles.lane} testID={testID}>
      <View style={styles.gutter}>
        <Text style={styles.laneLabel} numberOfLines={1}>
          {label}
        </Text>
        {hint ? (
          <Text style={styles.laneHint} numberOfLines={1}>
            {hint}
          </Text>
        ) : null}
      </View>
      <View style={[styles.plot, { height }]}>{children}</View>
    </View>
  );
}

const ContextLane = memo(function ContextLane({ bars }: { bars: readonly AxisBar[] }) {
  const { t } = useTranslation();
  const max = Math.max(0, ...bars.map((bar) => bar.contextTokens ?? 0));
  if (max === 0) return null;
  return (
    <Lane
      label={t("sessionInsights.facts.context")}
      hint={t("sessionInsights.chart.max", { value: formatTokens(max) })}
      height={88}
      testID="session-insights-lane-context"
    >
      {bars.map((bar) => (
        <View key={bar.startMs} style={styles.contextCell}>
          <View
            style={[
              styles.contextFill,
              bar.contextTokens === undefined && styles.contextUnknown,
              { height: barHeight(bar.contextTokens ?? 0, max) },
            ]}
          />
        </View>
      ))}
    </Lane>
  );
});

function ActionStack({ slot, max }: { slot: SessionInsightsSlot; max: number }): ReactElement {
  return (
    <View style={[styles.stack, { height: barHeight(actionCount(slot), max) }]}>
      {STACK_ORDER.map((kind) =>
        slot[kind] ? (
          <View key={kind} style={[kindStyles[kind], { flexGrow: slot[kind] }]} />
        ) : null,
      )}
    </View>
  );
}

function CostStack({ slot, max }: { slot: SessionInsightsSlot; max: number }): ReactElement {
  const total = slot.costUsd ?? 0;
  const warmUp = slot.warmUpCostUsd ?? 0;
  return (
    <View style={[styles.stack, { height: barHeight(total, max) }]}>
      {warmUp > 0 ? <View style={[styles.warmUpFill, { flexGrow: warmUp }]} /> : null}
      {total > warmUp ? <View style={[styles.neutralFill, { flexGrow: total - warmUp }]} /> : null}
    </View>
  );
}

const AmountLane = memo(function AmountLane({
  bars,
  lane,
}: {
  bars: readonly AxisBar[];
  lane: AxisLane;
}) {
  const { t } = useTranslation();
  const isCost = lane === "cost";
  const max = Math.max(
    0,
    ...bars.map((bar) => (isCost ? (bar.slot.costUsd ?? 0) : actionCount(bar.slot))),
  );
  return (
    <Lane
      label={t(isCost ? "sessionInsights.facts.cost" : "sessionInsights.facts.actions")}
      hint={
        max > 0
          ? t("sessionInsights.chart.max", { value: isCost ? formatUsdEstimate(max) : max })
          : undefined
      }
      height={64}
      testID={`session-insights-lane-${lane}`}
    >
      {bars.map((bar) => (
        <View key={bar.startMs} style={styles.cell}>
          {isCost ? (
            <CostStack slot={bar.slot} max={max} />
          ) : (
            <ActionStack slot={bar.slot} max={max} />
          )}
        </View>
      ))}
    </Lane>
  );
});

const WorkedLane = memo(function WorkedLane({ bars }: { bars: readonly AxisBar[] }) {
  const { t } = useTranslation();
  return (
    <Lane
      label={t("sessionInsights.facts.worked")}
      height={ROW_HEIGHT}
      testID="session-insights-lane-worked"
    >
      {bars.map((bar) => (
        <View key={bar.startMs} style={styles.workedCell}>
          <View
            style={[
              styles.workedFill,
              { width: percent(Math.min(1, (bar.slot.activeMs ?? 0) / (bar.endMs - bar.startMs))) },
            ]}
          />
        </View>
      ))}
    </Lane>
  );
});

const MarkLane = memo(function MarkLane({
  bars,
  mark,
}: {
  bars: readonly AxisBar[];
  mark: MarkKey;
}) {
  const { t } = useTranslation();
  return (
    <Lane
      label={t(`sessionInsights.facts.${mark}`)}
      height={ROW_HEIGHT}
      testID={`session-insights-lane-${mark}`}
    >
      {bars.map((bar) => (
        <View key={bar.startMs} style={styles.markCell}>
          {bar.slot[mark] ? <View style={[styles.mark, markStyles[mark]]} /> : null}
        </View>
      ))}
    </Lane>
  );
});

const SELECTED = { selected: true };
const NOT_SELECTED = { selected: false };

function BarTarget({
  bar,
  index,
  selected,
  hovered,
  onSelect,
  onHover,
}: {
  bar: AxisBar;
  index: number;
  selected: boolean;
  hovered: boolean;
  onSelect: (index: number) => void;
  onHover: (index: number | null) => void;
}): ReactElement {
  const facts = useBarFacts(bar);
  const press = useCallback(() => onSelect(index), [onSelect, index]);
  const enter = useCallback(() => onHover(index), [onHover, index]);
  const leave = useCallback(() => onHover(null), [onHover]);
  return (
    <View style={styles.target} onPointerEnter={enter} onPointerLeave={leave}>
      <PressHighlight
        style={[styles.targetFill, hovered && styles.targetHovered, selected && styles.targetOn]}
        onPress={press}
        accessibilityRole="button"
        accessibilityLabel={[formatSpan(bar.startMs, bar.endMs), ...facts].join(", ")}
        accessibilityState={selected ? SELECTED : NOT_SELECTED}
        testID={`session-insights-bar-${index}`}
      />
    </View>
  );
}

function signedTokens(tokens: number): string {
  return `${tokens < 0 ? "−" : "+"}${formatTokens(Math.abs(tokens))}`;
}

/** Everything a bar stands for, as "label value" pairs; what is zero is left out. */
function useBarFacts(bar: AxisBar): string[] {
  const { t } = useTranslation();
  const { slot } = bar;
  const facts: string[] = [];
  if (bar.contextTokens !== undefined) {
    const change = bar.contextChange ? ` (${signedTokens(bar.contextChange)})` : "";
    facts.push(`${t("sessionInsights.facts.context")} ${formatTokens(bar.contextTokens)}${change}`);
  }
  for (const kind of ACTION_KINDS) {
    if (slot[kind]) facts.push(`${t(`sessionInsights.kinds.${kind}`)} ${slot[kind]}`);
  }
  if (slot.failedActions) facts.push(`${t("sessionInsights.facts.failed")} ${slot.failedActions}`);
  for (const key of ["messages", "requests", "misses", "warmUps", "compactions"] as const) {
    if (slot[key]) facts.push(`${t(`sessionInsights.facts.${key}`)} ${slot[key]}`);
  }
  if (slot.activeMs && slot.activeMs >= 1_000) {
    facts.push(`${t("sessionInsights.facts.worked")} ${formatLength(slot.activeMs)}`);
  }
  if (slot.costUsd) facts.push(`≈ ${formatUsdEstimate(slot.costUsd)}`);
  return facts;
}

function BarDetail({
  bar,
  pinned,
  canZoom,
  onStep,
  onZoomIn,
  onClear,
}: {
  bar: AxisBar;
  /** Chosen, not only pointed at, so the controls for it show. */
  pinned: boolean;
  canZoom: boolean;
  onStep: (by: number) => void;
  onZoomIn: () => void;
  onClear: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const facts = useBarFacts(bar);
  const quiet = Object.keys(bar.slot).length === 1;
  const previous = useCallback(() => onStep(-1), [onStep]);
  const next = useCallback(() => onStep(1), [onStep]);
  return (
    <>
      <Text style={styles.detailTitle}>{formatSpan(bar.startMs, bar.endMs)}</Text>
      <Text style={styles.note}>
        {[...facts, ...(quiet ? [t("sessionInsights.chart.quiet")] : [])].join(" · ")}
      </Text>
      {pinned ? (
        <View style={styles.detailActions}>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={ChevronLeft}
            onPress={previous}
            accessibilityLabel={t("sessionInsights.chart.previous")}
            testID="session-insights-bar-previous"
          />
          <Button
            variant="ghost"
            size="sm"
            leftIcon={ChevronRight}
            onPress={next}
            accessibilityLabel={t("sessionInsights.chart.next")}
            testID="session-insights-bar-next"
          />
          {canZoom ? (
            <Button
              variant="outline"
              size="sm"
              onPress={onZoomIn}
              testID="session-insights-zoom-in"
            >
              {t("sessionInsights.chart.zoomIn")}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onPress={onClear} testID="session-insights-bar-clear">
            {t("sessionInsights.chart.clear")}
          </Button>
        </View>
      ) : null}
    </>
  );
}

function Legend({ bars, lane }: { bars: readonly AxisBar[]; lane: AxisLane }): ReactElement | null {
  const { t } = useTranslation();
  const totals = useMemo(
    () =>
      ACTION_KINDS.map((kind) => ({
        kind,
        count: bars.reduce((sum, bar) => sum + (bar.slot[kind] ?? 0), 0),
      })).filter((entry) => entry.count > 0),
    [bars],
  );
  if (lane === "cost") {
    if (!bars.some((bar) => bar.slot.warmUpCostUsd)) return null;
    return (
      <View style={styles.legend}>
        <LegendItem style={styles.neutralFill} label={t("sessionInsights.cost.work")} />
        <LegendItem style={styles.warmUpFill} label={t("sessionInsights.facts.warmUps")} />
      </View>
    );
  }
  return (
    <View style={styles.legend}>
      {totals.map(({ kind, count }) => (
        <LegendItem
          key={kind}
          style={kindStyles[kind]}
          label={`${t(`sessionInsights.kinds.${kind}`)} ${count.toLocaleString()}`}
        />
      ))}
    </View>
  );
}

export function LegendItem({ style, label }: { style: object; label: string }): ReactElement {
  return (
    <View style={styles.legendItem}>
      <View style={[styles.swatch, style]} />
      <Text style={styles.note}>{label}</Text>
    </View>
  );
}

/**
 * The session on one time axis: how large the context was, what the agent did, and the moments
 * that explain it, one lane under the other so a column is one stretch of time in all of them.
 */
export function ActivityChart({
  insights,
  bars,
  lane,
  selected,
  onSelect,
  onZoomIn,
}: {
  insights: SessionInsights;
  bars: readonly AxisBar[];
  lane: AxisLane;
  selected: number | null;
  onSelect: (index: number | null) => void;
  onZoomIn: (bar: AxisBar) => void;
}): ReactElement {
  const { t } = useTranslation();
  // Held by its time, like the chosen bar: a live session regroups its bars as requests arrive.
  const [hoveredMs, setHoveredMs] = useState<number | null>(null);
  const toggle = useCallback(
    (index: number) => onSelect(index === selected ? null : index),
    [onSelect, selected],
  );
  const step = useCallback(
    (by: number) => {
      if (selected === null) return;
      onSelect(Math.min(bars.length - 1, Math.max(0, selected + by)));
    },
    [onSelect, selected, bars.length],
  );
  const clear = useCallback(() => onSelect(null), [onSelect]);
  const setHovered = useCallback(
    (index: number | null) => setHoveredMs(index === null ? null : (bars[index]?.startMs ?? null)),
    [bars],
  );
  const active = selected === null ? bars.find((bar) => bar.startMs === hoveredMs) : bars[selected];
  const zoomIn = useCallback(() => {
    if (active) onZoomIn(active);
  }, [active, onZoomIn]);
  const { range } = insights;
  const firstMs = bars[0]?.startMs ?? range.startMs;
  const lastMs = bars.at(-1)?.endMs ?? range.endMs;
  return (
    <View style={styles.chart} testID="session-insights-chart">
      <View style={styles.lanes}>
        <ContextLane bars={bars} />
        <AmountLane bars={bars} lane={lane} />
        <WorkedLane bars={bars} />
        {MARK_ROWS.map((mark) =>
          bars.some((bar) => bar.slot[mark]) ? (
            <MarkLane key={mark} bars={bars} mark={mark} />
          ) : null,
        )}
        <View style={styles.targets}>
          {bars.map((bar, index) => (
            <BarTarget
              key={bar.startMs}
              bar={bar}
              index={index}
              selected={selected === index}
              hovered={hoveredMs === bar.startMs}
              onSelect={toggle}
              onHover={setHovered}
            />
          ))}
        </View>
      </View>
      <View style={styles.axis}>
        {AXIS_TICKS.map(({ at, align }) => (
          <Text key={at} style={[styles.laneHint, styles.tick, align]}>
            {formatAxisTime(firstMs + (lastMs - firstMs) * at, {
              startMs: firstMs,
              endMs: lastMs,
            })}
          </Text>
        ))}
      </View>
      <Legend bars={bars} lane={lane} />
      <View style={styles.detail} testID="session-insights-detail">
        {active ? (
          <BarDetail
            bar={active}
            pinned={selected !== null}
            canZoom={insights.slotMs > MIN_ZOOM_SLOT_MS && Object.keys(active.slot).length > 1}
            onStep={step}
            onZoomIn={zoomIn}
            onClear={clear}
          />
        ) : (
          <Text style={styles.note}>
            {t("sessionInsights.chart.hint", { duration: formatLength(insights.slotMs) })}
          </Text>
        )}
      </View>
    </View>
  );
}

const AXIS_TICKS = [
  { at: 0, align: { textAlign: "left" } },
  { at: 0.5, align: { textAlign: "center" } },
  { at: 1, align: { textAlign: "right" } },
] as const;
/** Below this a slot is a request or two, which the list under the chart already shows. */
const MIN_ZOOM_SLOT_MS = 30_000;
const ROW_HEIGHT = 14;
/** Lane names sit here, so every lane starts at the same time. */
const GUTTER = 88;
const GUTTER_GAP = 8;

const styles = StyleSheet.create((theme: Theme) => ({
  chart: {
    gap: theme.spacing[2],
  },
  lanes: {
    gap: theme.spacing[2],
  },
  lane: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: GUTTER_GAP,
  },
  gutter: {
    width: GUTTER,
    justifyContent: "flex-start",
  },
  laneLabel: {
    fontSize: theme.fontSize.sm,
    lineHeight: ROW_HEIGHT,
    color: theme.colors.foreground,
  },
  laneHint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
  plot: {
    flex: 1,
    flexDirection: "row",
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  contextCell: {
    flex: 1,
    justifyContent: "flex-end",
  },
  // A wash under a solid edge, so the lane reads as one line over time and not as many bars.
  contextFill: {
    backgroundColor: theme.colors.surface3,
    borderTopWidth: 2,
    borderTopColor: theme.colors.foreground,
  },
  contextUnknown: {
    borderTopWidth: 0,
  },
  cell: {
    flex: 1,
    justifyContent: "flex-end",
    paddingHorizontal: 0.5,
  },
  stack: {
    borderTopLeftRadius: 2,
    borderTopRightRadius: 2,
    overflow: "hidden",
    gap: 1,
  },
  neutralFill: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  // Amber, the warm-up flame's color.
  warmUpFill: {
    backgroundColor: theme.colors.statusDotWarning,
  },
  workedCell: {
    flex: 1,
    justifyContent: "center",
  },
  workedFill: {
    height: 6,
    backgroundColor: theme.colors.accent,
  },
  markCell: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  mark: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  targets: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    left: GUTTER + GUTTER_GAP,
    flexDirection: "row",
  },
  target: {
    flex: 1,
  },
  targetFill: {
    flex: 1,
    opacity: 0.16,
  },
  targetHovered: {
    backgroundColor: theme.colors.foregroundMuted,
  },
  targetOn: {
    backgroundColor: theme.colors.foreground,
  },
  tick: {
    flex: 1,
  },
  axis: {
    flexDirection: "row",
    marginLeft: GUTTER + GUTTER_GAP,
  },
  legend: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
  },
  legendItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  swatch: {
    width: 8,
    height: 8,
    borderRadius: 2,
  },
  // Always there at one height, so pointing along the chart does not move what is below it.
  detail: {
    minHeight: 76,
    justifyContent: "center",
    gap: theme.spacing[1],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  detailTitle: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  detailActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  note: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
}));

export const kindStyles = StyleSheet.create((theme: Theme) => ({
  commands: { backgroundColor: theme.colors.chartBlue },
  edits: { backgroundColor: theme.colors.chartOrange },
  reads: { backgroundColor: theme.colors.chartAqua },
  other: { backgroundColor: theme.colors.foregroundMuted },
}));

const markStyles = StyleSheet.create((theme: Theme) => ({
  messages: { backgroundColor: theme.colors.foregroundMuted },
  misses: { backgroundColor: theme.colors.statusDotDanger },
  warmUps: { backgroundColor: theme.colors.statusDotWarning },
  compactions: { backgroundColor: theme.colors.statusMerged },
}));
