import React, { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type {
  SessionGrowthSource,
  SessionInsights,
  SessionInsightsCompaction,
  SessionInsightsTurn,
} from "@getpaseo/protocol/session-insights";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { Theme } from "@/styles/theme";
import { effectiveInputUsdPerMTok } from "../money-stats";
import { formatUsdEstimate } from "../prompt-cache-cost";
import { describeReportedCost, type ReportedCost } from "../prompt-cache-explorer";
import { LegendItem, kindStyles } from "./activity-chart";
import { formatClock, formatDay, formatLength, formatPercent, formatTokens } from "./format";

export function Section({
  children,
  testID,
}: {
  children: ReactNode;
  testID?: string;
}): ReactElement {
  return (
    <View style={styles.section} testID={testID}>
      {children}
    </View>
  );
}

/** A section's title, with its controls beside it. */
export function SectionHeader({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}): ReactElement {
  return (
    <View style={styles.header}>
      <Text style={styles.title}>{title}</Text>
      {children}
    </View>
  );
}

/** A bar as long as its share of the longest one. */
function ShareBar({ share, fill }: { share: number; fill: object }): ReactElement {
  const length = useMemo(() => ({ flex: share }), [share]);
  const rest = useMemo(() => ({ flex: 1 - share }), [share]);
  return (
    <View style={styles.barTrack}>
      <View style={[styles.bar, fill, length]} />
      <View style={rest} />
    </View>
  );
}

function Tile({
  label,
  value,
  hint,
  danger = false,
  testID,
}: {
  label: string;
  value: string;
  hint?: string | undefined;
  danger?: boolean;
  testID: string;
}): ReactElement {
  return (
    <View style={styles.tile}>
      <Text style={styles.note} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.tileValue, danger && styles.danger]} testID={testID}>
        {value}
      </Text>
      {hint ? <Text style={styles.hint}>{hint}</Text> : null}
    </View>
  );
}

export function Totals({
  insights,
  contextLimit,
}: {
  insights: SessionInsights;
  /** The agent's context window, when it reports one. */
  contextLimit: number | null;
}): ReactElement {
  const { t } = useTranslation();
  const { totals, range } = insights;
  const { requests } = totals;
  return (
    <View style={styles.tiles}>
      <Tile
        label={t("sessionInsights.facts.worked")}
        value={formatLength(totals.activeMs)}
        hint={t("sessionInsights.facts.ofTime", {
          duration: formatLength(range.endMs - range.startMs),
        })}
        testID="session-insights-worked"
      />
      <Tile
        label={t("sessionInsights.facts.actions")}
        value={totals.actions.toLocaleString()}
        hint={
          totals.failedActions > 0
            ? `${t("sessionInsights.facts.failed")} ${totals.failedActions.toLocaleString()}`
            : undefined
        }
        testID="session-insights-actions"
      />
      {totals.peakContextTokens > 0 ? (
        <Tile
          label={t("sessionInsights.facts.peakContext")}
          value={formatTokens(totals.peakContextTokens)}
          hint={
            contextLimit
              ? t("sessionInsights.facts.ofTokens", { tokens: formatTokens(contextLimit) })
              : undefined
          }
          testID="session-insights-peak-context"
        />
      ) : null}
      {requests > 0 ? (
        <>
          <Tile
            label={t("sessionInsights.facts.misses")}
            value={totals.misses.toLocaleString()}
            danger={totals.misses > 0}
            testID="prompt-cache-insights-misses"
          />
          <Tile
            label={t("sessionInsights.facts.hitRate")}
            value={formatPercent(totals.hits / requests)}
            testID="prompt-cache-insights-hit-rate"
          />
          <Tile
            label={t("sessionInsights.facts.fromCache")}
            value={formatPercent(totals.cachedShare)}
            testID="session-insights-from-cache"
          />
        </>
      ) : null}
    </View>
  );
}

function sourceStyle(source: SessionGrowthSource): object {
  return source === "messages" || source === "replies" ? kindStyles.other : kindStyles[source];
}

export function GrowthSection({
  growth,
}: {
  growth: SessionInsights["growth"];
}): ReactElement | null {
  const { t } = useTranslation();
  const total = growth.sources.reduce((sum, entry) => sum + entry.tokens, 0);
  const largest = growth.sources[0]?.tokens ?? 0;
  if (total === 0) return null;
  return (
    <Section testID="session-insights-growth">
      <SectionHeader title={t("sessionInsights.growth.title")} />
      <View style={styles.rows}>
        {growth.sources.map(({ source, tokens }) => (
          <View key={source} style={styles.barRow} testID={`session-insights-growth-${source}`}>
            <Text style={styles.barLabel}>{t(`sessionInsights.kinds.${source}`)}</Text>
            <ShareBar share={tokens / largest} fill={sourceStyle(source)} />
            <Text style={styles.barValue}>
              {formatTokens(tokens)} · {formatPercent(tokens / total)}
            </Text>
          </View>
        ))}
      </View>
      <Text style={styles.note}>{t("sessionInsights.growth.note")}</Text>
      {growth.jumps.length > 0 ? (
        <View style={styles.rows} testID="session-insights-jumps">
          <Text style={styles.subTitle}>{t("sessionInsights.growth.jumps")}</Text>
          {growth.jumps.map((jump) => (
            <MomentRow
              key={jump.atMs}
              atMs={jump.atMs}
              title={t("sessionInsights.growth.jump", {
                added: formatTokens(jump.addedTokens),
                context: formatTokens(jump.contextTokens),
              })}
              detail={[
                jump.label ?? t(`sessionInsights.kinds.${jump.source}`),
                ...(jump.others > 0
                  ? [t("sessionInsights.growth.others", { count: jump.others })]
                  : []),
              ].join(" · ")}
            />
          ))}
        </View>
      ) : null}
    </Section>
  );
}

function MomentRow({
  atMs,
  title,
  detail,
}: {
  atMs: number;
  title: string;
  detail: string;
}): ReactElement {
  return (
    <View style={styles.moment}>
      <Text style={styles.momentTime}>{`${formatDay(atMs)}\n${formatClock(atMs)}`}</Text>
      <View style={styles.momentBody}>
        <Text style={styles.text} numberOfLines={2}>
          {title}
        </Text>
        {detail ? (
          <Text style={styles.note} numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

type TurnRanking = "longest" | "costliest" | "mostContext";

const TURN_RANK: Record<TurnRanking, (turn: SessionInsightsTurn) => number> = {
  longest: (turn) => turn.endMs - turn.startMs,
  costliest: (turn) => turn.costUsd ?? 0,
  mostContext: (turn) => turn.addedTokens,
};
const TURN_LIMIT = 5;

export function TurnsSection({
  turns,
}: {
  turns: readonly SessionInsightsTurn[];
}): ReactElement | null {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<TurnRanking>("longest");
  const rankings = (Object.keys(TURN_RANK) as TurnRanking[]).filter((ranking) =>
    turns.some((turn) => TURN_RANK[ranking](turn) > 0),
  );
  const ranking = rankings.includes(chosen) ? chosen : rankings[0];
  const options = useMemo(
    () =>
      rankings.map((value) => ({
        value,
        label: t(`sessionInsights.turns.${value}`),
        testID: `session-insights-turns-${value}`,
      })),
    // The list is rebuilt every render; which rankings have data is what decides it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rankings.join(), t],
  );
  if (!ranking) return null;
  const rank = TURN_RANK[ranking];
  const listed = turns
    .filter((turn) => rank(turn) > 0)
    .sort((a, b) => rank(b) - rank(a))
    .slice(0, TURN_LIMIT);
  return (
    <Section testID="session-insights-turns">
      <SectionHeader title={t("sessionInsights.turns.title")}>
        {options.length > 1 ? (
          <SegmentedControl options={options} value={ranking} onValueChange={setChosen} size="sm" />
        ) : null}
      </SectionHeader>
      <View style={styles.rows}>
        {listed.map((turn) => (
          <MomentRow
            key={turn.startMs}
            atMs={turn.startMs}
            title={turn.prompt ?? t("sessionInsights.turns.noPrompt")}
            detail={[
              formatLength(turn.endMs - turn.startMs),
              ...(turn.costUsd ? [`≈ ${formatUsdEstimate(turn.costUsd)}`] : []),
              t("sessionInsights.growth.jump", {
                added: formatTokens(turn.addedTokens),
                context: formatTokens(turn.contextTokens),
              }),
              `${t("sessionInsights.facts.actions")} ${turn.actions}`,
              ...(turn.misses > 0 ? [`${t("sessionInsights.facts.misses")} ${turn.misses}`] : []),
            ].join(" · ")}
          />
        ))}
      </View>
    </Section>
  );
}

/** The newest few; the chart marks every one. */
const COMPACTION_LIMIT = 5;

export function CompactionsSection({
  compactions,
}: {
  compactions: readonly SessionInsightsCompaction[];
}): ReactElement | null {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const showAll = useCallback(() => setAll(true), []);
  if (compactions.length === 0) return null;
  const listed = all ? compactions : compactions.slice(0, COMPACTION_LIMIT);
  const cause = (compaction: SessionInsightsCompaction) => {
    if (compaction.atIdleCap) return t("sessionInsights.compactions.cap");
    return compaction.trigger === "manual" ? "/compact" : t("sessionInsights.compactions.auto");
  };
  return (
    <Section testID="session-insights-compactions">
      <SectionHeader title={t("sessionInsights.facts.compactions")} />
      <View style={styles.rows}>
        {listed.map((compaction) => (
          <MomentRow
            key={compaction.atMs}
            atMs={compaction.atMs}
            title={
              [compaction.beforeTokens, compaction.afterTokens]
                .flatMap((tokens) => (tokens === undefined ? [] : [formatTokens(tokens)]))
                .join(" → ") || cause(compaction)
            }
            detail={compaction.beforeTokens === undefined ? "" : cause(compaction)}
          />
        ))}
      </View>
      {listed.length < compactions.length ? (
        <Button variant="ghost" onPress={showAll} testID="session-insights-compactions-more">
          {t("sessionInsights.requests.showMore")}
        </Button>
      ) : null}
    </Section>
  );
}

export function CostSection({
  cost,
  reported,
  showRate,
}: {
  cost: SessionInsights["cost"];
  /** What the agent itself reports; only the whole session compares with it. */
  reported: ReportedCost | null;
  /** Money stats are on, so the effective input rate shows. */
  showRate: boolean;
}): ReactElement | null {
  const { t } = useTranslation();
  const total = cost.warmUpUsd + cost.workUsd;
  if (total <= 0) return null;
  const warmShare = cost.warmUpUsd / total;
  const rate = showRate ? effectiveInputUsdPerMTok(cost) : null;
  const { payback } = cost;
  const reportedText = reported ? describeReportedCost(reported) : null;
  return (
    <Section testID="prompt-cache-insights-cost">
      <SectionHeader title={t("sessionInsights.cost.title")} />
      <View style={styles.split}>
        <View style={[kindStyles.other, { flex: 1 - warmShare }]} />
        {warmShare > 0 ? <View style={[styles.warmUp, { flex: warmShare }]} /> : null}
      </View>
      <View style={styles.legend}>
        <LegendItem
          style={kindStyles.other}
          label={`${t("sessionInsights.cost.work")} ≈ ${formatUsdEstimate(cost.workUsd)} · ${formatPercent(1 - warmShare)}`}
        />
        {warmShare > 0 ? (
          <LegendItem
            style={styles.warmUp}
            label={`${t("sessionInsights.facts.warmUps")} ≈ ${formatUsdEstimate(cost.warmUpUsd)} · ${formatPercent(warmShare)}`}
          />
        ) : null}
      </View>
      {rate === null ? null : (
        <Text style={styles.text} testID="prompt-cache-insights-effective-rate">
          {t("sessionInsights.cost.rate", { usd: formatUsdEstimate(rate) })}
        </Text>
      )}
      {payback.kept > 0 ? (
        <Text style={styles.text} testID="prompt-cache-insights-payback">
          {t("sessionInsights.cost.kept", {
            count: payback.kept,
            usd: formatUsdEstimate(payback.savedUsd),
          })}
        </Text>
      ) : null}
      {payback.lapsed > 0 ? (
        <Text style={styles.text} testID="prompt-cache-insights-lapsed">
          {t("sessionInsights.cost.lapsed", {
            count: payback.lapsed,
            usd: formatUsdEstimate(payback.lapsedUsd),
          })}
        </Text>
      ) : null}
      {reportedText ? (
        <Text style={styles.note} testID="prompt-cache-insights-reported-cost">
          {reportedText}
        </Text>
      ) : null}
      {cost.unpriced > 0 ? (
        <Text style={styles.note}>
          {t("sessionInsights.cost.unpriced", { count: cost.unpriced })}
        </Text>
      ) : null}
    </Section>
  );
}

/**
 * How long the agent waited between turns, so the user can see which cache window their own pace
 * needs, and what each would have cost.
 */
export function GapsSection({
  gaps,
  strategies,
  windowAdvice,
}: {
  gaps: SessionInsights["gaps"];
  /** Empty while money stats are off or the model has no price. */
  strategies: SessionInsights["strategies"];
  /** Only an agent with Cache windows and warm-up (first-party Claude) has that choice to make. */
  windowAdvice: boolean;
}): ReactElement | null {
  const { t } = useTranslation();
  const total = gaps.reduce((sum, gap) => sum + gap.count, 0);
  if (total === 0) return null;
  const most = Math.max(...gaps.map((gap) => gap.count));
  const lowest = Math.min(...strategies.map((strategy) => strategy.totalUsd));
  return (
    <Section testID="session-insights-gaps">
      <SectionHeader title={t("sessionInsights.gaps.title")} />
      <View style={styles.rows}>
        {gaps.map((gap) => (
          <View key={gap.key} testID={`prompt-cache-activity-gap-${gap.key}`}>
            <View style={styles.barRow}>
              <Text style={styles.barLabel}>{t(`sessionInsights.gaps.${gap.key}`)}</Text>
              <ShareBar share={gap.count / most} fill={kindStyles.other} />
              <Text style={styles.barValue}>
                {gap.count}
                {gap.count > 0 ? ` · ${formatLength(gap.totalMs)}` : ""}
              </Text>
            </View>
            {windowAdvice ? (
              <Text style={styles.hint}>{t(`sessionInsights.gaps.covers.${gap.key}`)}</Text>
            ) : null}
          </View>
        ))}
      </View>
      {windowAdvice && strategies.length > 0 ? (
        <View style={styles.rows} testID="prompt-cache-activity-costs">
          <Text style={styles.subTitle}>{t("sessionInsights.strategies.title")}</Text>
          {strategies.map((strategy) => (
            <View key={strategy.key} style={styles.strategy}>
              <View style={styles.momentBody}>
                <Text style={styles.text}>{t(`sessionInsights.strategies.${strategy.key}`)}</Text>
                <Text style={styles.hint}>
                  {t("sessionInsights.strategies.covered", {
                    covered: strategy.covered,
                    total: strategy.gaps,
                  })}
                </Text>
              </View>
              <Text style={[styles.text, strategy.totalUsd === lowest && styles.strong]}>
                ≈ {formatUsdEstimate(strategy.totalUsd)}
                {strategy.totalUsd === lowest ? ` · ${t("sessionInsights.strategies.lowest")}` : ""}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </Section>
  );
}

const styles = StyleSheet.create((theme: Theme) => ({
  section: {
    gap: theme.spacing[2],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  title: {
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  subTitle: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
    marginTop: theme.spacing[1],
  },
  text: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  strong: {
    fontWeight: theme.fontWeight.medium,
  },
  note: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  hint: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  danger: {
    color: theme.colors.statusDanger,
  },
  tiles: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[2],
  },
  tile: {
    flexGrow: 1,
    flexBasis: 100,
    gap: 2,
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  tileValue: {
    fontSize: theme.fontSize.lg,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.semibold,
  },
  rows: {
    gap: theme.spacing[2],
  },
  barRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  barLabel: {
    width: 104,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  barTrack: {
    flex: 1,
    flexDirection: "row",
  },
  bar: {
    height: 10,
    borderTopRightRadius: 4,
    borderBottomRightRadius: 4,
  },
  barValue: {
    minWidth: 88,
    textAlign: "right",
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontVariant: ["tabular-nums"],
  },
  moment: {
    flexDirection: "row",
    gap: theme.spacing[3],
  },
  momentTime: {
    width: 72,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
  momentBody: {
    flex: 1,
    gap: 2,
  },
  split: {
    flexDirection: "row",
    height: 10,
    gap: 2,
    borderRadius: 3,
    overflow: "hidden",
  },
  // Amber, the warm-up flame's color.
  warmUp: {
    backgroundColor: theme.colors.statusDotWarning,
  },
  legend: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: theme.spacing[3],
    rowGap: theme.spacing[1],
  },
  strategy: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));
