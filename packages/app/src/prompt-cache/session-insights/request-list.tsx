import React, { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { RequestPricer } from "@getpaseo/protocol/claude-pricing";
import type { SessionRequestFilter } from "@getpaseo/protocol/session-insights";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { Theme } from "@/styles/theme";
import {
  describeRequest,
  formatListTime,
  spansSeveralDays,
  type RequestRow,
} from "../prompt-cache-explorer";
import { describeWarmUpStop } from "../warm-up-stop";
import { formatMoment, formatSpan } from "./format";
import { useSessionRequests, type InsightsSource } from "./queries";
import { Section, SectionHeader } from "./sections";

/** Request rows shown before "Show more"; the chart already places every request in time. */
const PAGE = 10;

const FILTERS: ReadonlyArray<{ value: SessionRequestFilter; key: string }> = [
  { value: "all", key: "sessionInsights.requests.all" },
  { value: "misses", key: "sessionInsights.facts.misses" },
  { value: "warm-ups", key: "sessionInsights.facts.warmUps" },
  { value: "turns", key: "sessionInsights.requests.turns" },
];

export function RequestsSection({
  source,
  range,
  selected,
  initialFilter,
  price,
  warmUp,
}: {
  source: InsightsSource;
  range: { fromMs: number; toMs: number | undefined };
  /** The bar the list is narrowed to, named in the title. */
  selected: { startMs: number; endMs: number } | null;
  initialFilter: SessionRequestFilter;
  price: RequestPricer;
  /** Without warm-up (Codex, OpenCode) there are no warm-up requests to filter to. */
  warmUp: boolean;
}): ReactElement | null {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<SessionRequestFilter>(initialFilter);
  const [limit, setLimit] = useState(PAGE);
  const listed = useSessionRequests(source, range, filter, limit);
  const options = useMemo(
    () =>
      FILTERS.filter((option) => warmUp || option.value !== "warm-ups").map(({ value, key }) => ({
        value,
        label: t(key),
        testID: `prompt-cache-insights-filter-${value}`,
      })),
    [t, warmUp],
  );
  const changeFilter = useCallback((next: SessionRequestFilter) => {
    setFilter(next);
    setLimit(PAGE);
  }, []);
  const showMore = useCallback(() => setLimit((current) => current + PAGE * 3), []);
  const rows = listed?.requests ?? [];
  const dated = spansSeveralDays(rows.map((row) => row.entry.at));
  const stop = listed?.openWarmUpStop;
  return (
    <Section testID="session-insights-requests">
      <SectionHeader
        title={`${t("sessionInsights.requests.title")} · ${(listed?.total ?? 0).toLocaleString()}`}
      >
        <SegmentedControl
          options={options}
          value={filter}
          onValueChange={changeFilter}
          size="sm"
          testID="prompt-cache-insights-filter"
        />
      </SectionHeader>
      {selected ? (
        <Text style={styles.note}>{formatSpan(selected.startMs, selected.endMs)}</Text>
      ) : null}
      {stop && !selected ? (
        <Text style={styles.note} testID="prompt-cache-insights-open-stop">
          {`${formatMoment(Date.parse(stop.at))} · ${describeWarmUpStop(stop)}`}
        </Text>
      ) : null}
      {listed && rows.length === 0 ? (
        <Text style={styles.note}>{t("sessionInsights.requests.none")}</Text>
      ) : null}
      {rows.map(({ entry, switchedAccount, warmUpStop }) => (
        <RequestListRow
          key={`${entry.at}-${entry.kind}`}
          withDate={dated}
          row={describeRequest({
            entry,
            price,
            cacheWindowMs: source.cacheWindowMs,
            switchedAccount,
            warmUpStop,
          })}
        />
      ))}
      {listed && listed.total > rows.length && rows.length >= limit ? (
        <Button variant="ghost" onPress={showMore} testID="prompt-cache-insights-show-more">
          {t("sessionInsights.requests.showMore")}
        </Button>
      ) : null}
    </Section>
  );
}

function RequestListRow({ row, withDate }: { row: RequestRow; withDate: boolean }): ReactElement {
  return (
    <View style={styles.row}>
      <Text style={[styles.time, row.tone === "miss" && styles.danger]}>
        {formatListTime(row.at, withDate)}
      </Text>
      <View style={styles.body}>
        <Text style={styles.text}>
          <Text style={styles.kind}>{row.kind}</Text>
          <Text
            style={[
              styles.note,
              row.tone === "hit" && styles.success,
              row.tone === "miss" && styles.danger,
            ]}
          >
            {" "}
            · {row.outcome}
          </Text>
        </Text>
        <Text style={styles.note}>{row.detail}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme: Theme) => ({
  note: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  text: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  kind: {
    fontWeight: theme.fontWeight.medium,
  },
  success: {
    color: theme.colors.statusSuccess,
  },
  danger: {
    color: theme.colors.statusDanger,
  },
  row: {
    flexDirection: "row",
    gap: theme.spacing[3],
  },
  body: {
    flex: 1,
    gap: 2,
  },
  time: {
    minWidth: 72,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
}));
