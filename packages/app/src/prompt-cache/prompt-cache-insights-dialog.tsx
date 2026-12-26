import React, { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { FIVE_MINUTE_CACHE_WINDOW_MS } from "@getpaseo/protocol/agent-cache-warm";
import { createRequestPricer } from "@getpaseo/protocol/claude-pricing";
import type { SessionInsights } from "@getpaseo/protocol/session-insights";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";
import { resolveMoneyStatsPrices } from "./money-stats";
import { useMoneyStatsEnabled } from "./money-stats-context";
import type { ReportedCost } from "./prompt-cache-explorer";
import { ActivityChart } from "./session-insights/activity-chart";
import { formatMoment, formatSpan } from "./session-insights/format";
import {
  useSessionInsights,
  type InsightsLoad,
  type InsightsSource,
  type InsightsView,
} from "./session-insights/queries";
import { RequestsSection } from "./session-insights/request-list";
import {
  CompactionsSection,
  CostSection,
  GapsSection,
  GrowthSection,
  Section,
  SectionHeader,
  Totals,
  TurnsSection,
} from "./session-insights/sections";
import {
  buildAxis,
  presetsFor,
  type AxisBar,
  type AxisLane,
  type RangePreset,
} from "./session-insights/time-axis";
import { isFirstPartyClaudeAgent, usePromptCacheAgent } from "./use-prompt-cache";
import { describeWakeUpHold } from "./warm-up-stop";

/** Bars the time axis has room for: thinner than this and a finger cannot pick one. */
const PHONE_SLOTS = 36;
const DESKTOP_SLOTS = 72;

const WHOLE_SESSION: InsightsView = { kind: "preset", preset: "all" };

/** What the window needs from the agent itself, beyond the recorded session. */
interface SessionFacts {
  /** The model has a price, so the strategy comparison can show. */
  priced: boolean;
  /**
   * The agent has warm-up and Cache windows (first-party Claude). Codex and OpenCode have
   * neither, so the window advice and the warm-up figures stay out of their insights.
   */
  warmUp: boolean;
  contextLimit: number | null;
  reported: ReportedCost;
}

export function PromptCacheInsightsDialog({
  serverId,
  agentId,
  visible,
  onClose,
  revision,
  cacheWindowMs,
}: {
  serverId: string;
  agentId: string;
  visible: boolean;
  onClose: () => void;
  revision: number;
  cacheWindowMs: number;
}): ReactElement {
  const { t } = useTranslation();
  const agent = usePromptCacheAgent(serverId, agentId);
  const model = agent?.model ?? agent?.runtimeInfo?.model ?? null;
  const source: InsightsSource = useMemo(
    () => ({ serverId, agentId, revision, cacheWindowMs, model }),
    [serverId, agentId, revision, cacheWindowMs, model],
  );
  // Zooming goes in steps, and each step back returns to the one before.
  const [views, setViews] = useState<InsightsView[]>([WHOLE_SESSION]);
  const compact = useIsCompactFormFactor();
  const load = useSessionInsights(
    source,
    views.at(-1) ?? WHOLE_SESSION,
    compact ? PHONE_SLOTS : DESKTOP_SLOTS,
  );
  const priced = resolveMoneyStatsPrices(agent) !== null;
  const warmUp = isFirstPartyClaudeAgent(agent);
  const contextLimit = agent?.lastUsage?.contextWindowMaxTokens ?? null;
  const claudeCodeUsd = agent?.lastUsage?.totalCostUsd ?? null;
  const warmUpUsd = agent?.warmUpCostUsd ?? null;
  const facts: SessionFacts = useMemo(
    () => ({ priced, warmUp, contextLimit, reported: { claudeCodeUsd, warmUpUsd } }),
    [priced, warmUp, contextLimit, claudeCodeUsd, warmUpUsd],
  );
  const header = useMemo(() => ({ title: t("sessionInsights.title") }), [t]);
  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      desktopMaxWidth={760}
      testID="prompt-cache-insights"
    >
      {agent?.wakeUpHold ? (
        <Text style={styles.note} testID="prompt-cache-insights-wake-up-hold">
          {describeWakeUpHold(agent.wakeUpHold)}
        </Text>
      ) : null}
      <InsightsBody
        load={load}
        source={source}
        facts={facts}
        views={views}
        onViewsChange={setViews}
      />
    </AdaptiveModalSheet>
  );
}

interface ExplorerProps {
  source: InsightsSource;
  facts: SessionFacts;
  views: readonly InsightsView[];
  onViewsChange: (views: InsightsView[]) => void;
}

function InsightsBody({ load, ...props }: { load: InsightsLoad } & ExplorerProps): ReactElement {
  const { t } = useTranslation();
  switch (load.kind) {
    case "loading":
    case "unsupported":
    case "empty":
      return <Text style={styles.note}>{t(`sessionInsights.${load.kind}`)}</Text>;
    case "error":
      return <Text style={styles.note}>{load.message}</Text>;
    case "ready":
      return <InsightsExplorer insights={load.insights} current={load.current} {...props} />;
  }
}

/** Everything under the range bar describes the range on screen, so the figures always agree. */
function InsightsExplorer({
  insights,
  current,
  source,
  facts,
  views,
  onViewsChange,
}: ExplorerProps & { insights: SessionInsights; current: boolean }): ReactElement {
  const { t } = useTranslation();
  const moneyStats = useMoneyStatsEnabled();
  const [lane, setLane] = useState<AxisLane>("actions");
  // Held by its time, not its place: a live session regroups its bars as requests arrive.
  const [selectedMs, setSelectedMs] = useState<number | null>(null);
  const bars = useMemo(() => buildAxis(insights), [insights]);
  const index = bars.findIndex((bar) => bar.startMs === selectedMs);
  const selected = index === -1 ? null : index;
  const selectedBar = selected === null ? null : (bars[selected] ?? null);
  const select = useCallback(
    (next: number | null) => setSelectedMs(next === null ? null : (bars[next]?.startMs ?? null)),
    [bars],
  );
  const zoomTo = useCallback(
    (bar: AxisBar) => {
      setSelectedMs(null);
      onViewsChange([...views, { kind: "span", fromMs: bar.startMs, toMs: bar.endMs }]);
    },
    [views, onViewsChange],
  );
  const showPreset = useCallback(
    (preset: RangePreset) => {
      setSelectedMs(null);
      onViewsChange([{ kind: "preset", preset }]);
    },
    [onViewsChange],
  );
  const zoomOut = useCallback(() => {
    setSelectedMs(null);
    onViewsChange(views.slice(0, -1));
  }, [views, onViewsChange]);
  const view = views.at(-1) ?? WHOLE_SESSION;
  const wholeSession = view.kind === "preset" && view.preset === "all";
  const hasCost = insights.cost.workUsd + insights.cost.warmUpUsd > 0;
  const laneOptions = useMemo(
    () =>
      (["actions", "cost"] as const).map((value) => ({
        value,
        label: t(`sessionInsights.facts.${value}`),
        testID: `session-insights-lane-option-${value}`,
      })),
    [t],
  );
  // A chosen bar's requests belong next to it; otherwise the list is there to explain the misses.
  const requests = (
    <RangeRequests
      // A new range or bar starts the list over.
      key={selectedBar ? `bar:${selectedBar.startMs}` : `range:${JSON.stringify(view)}`}
      insights={insights}
      selectedBar={selectedBar}
      source={source}
      warmUp={facts.warmUp}
    />
  );
  return (
    <View style={[styles.content, !current && styles.stale]}>
      <RangeBar
        insights={insights}
        view={view}
        zoomed={views.length > 1}
        onPreset={showPreset}
        onZoomOut={zoomOut}
      />
      <RangeNotes insights={insights} />
      <Totals insights={insights} contextLimit={facts.contextLimit} />
      <Section>
        <SectionHeader title={t("sessionInsights.chart.title")}>
          {hasCost ? (
            <SegmentedControl
              options={laneOptions}
              value={lane}
              onValueChange={setLane}
              size="sm"
              testID="session-insights-lane"
            />
          ) : null}
        </SectionHeader>
        <ActivityChart
          insights={insights}
          bars={bars}
          lane={hasCost ? lane : "actions"}
          selected={selected}
          onSelect={select}
          onZoomIn={zoomTo}
        />
      </Section>
      {selectedBar ? requests : null}
      <GrowthSection growth={insights.growth} />
      <TurnsSection turns={insights.turns} />
      <CompactionsSection compactions={insights.compactions} />
      {selectedBar ? null : requests}
      <CostSection
        cost={insights.cost}
        reported={wholeSession ? facts.reported : null}
        showRate={moneyStats}
      />
      <GapsSection
        gaps={insights.gaps}
        strategies={moneyStats && facts.priced ? insights.strategies : []}
        windowAdvice={facts.warmUp}
      />
      <Text style={styles.note}>{t("sessionInsights.notes.method")}</Text>
    </View>
  );
}

/** The requests of the chosen bar, or of the whole range on screen. */
function RangeRequests({
  insights,
  selectedBar,
  source,
  warmUp,
}: {
  insights: SessionInsights;
  selectedBar: AxisBar | null;
  source: InsightsSource;
  warmUp: boolean;
}): ReactElement {
  const price = useMemo(
    () =>
      createRequestPricer({
        fallbackModel: source.model,
        fallbackTtl: source.cacheWindowMs > FIVE_MINUTE_CACHE_WINDOW_MS ? "1h" : "5m",
      }),
    [source.model, source.cacheWindowMs],
  );
  const listFromMs = selectedBar?.startMs ?? insights.range.startMs;
  // The session's end is open, so a request arriving now is listed.
  const rangeToMs =
    insights.range.endMs < insights.session.endMs ? insights.range.endMs : undefined;
  const listToMs = selectedBar ? selectedBar.endMs : rangeToMs;
  const listRange = useMemo(() => ({ fromMs: listFromMs, toMs: listToMs }), [listFromMs, listToMs]);
  return (
    <RequestsSection
      source={source}
      range={listRange}
      selected={selectedBar}
      initialFilter={!selectedBar && insights.totals.misses > 0 ? "misses" : "all"}
      price={price}
      warmUp={warmUp}
    />
  );
}

function RangeBar({
  insights,
  view,
  zoomed,
  onPreset,
  onZoomOut,
}: {
  insights: SessionInsights;
  view: InsightsView;
  zoomed: boolean;
  onPreset: (preset: RangePreset) => void;
  onZoomOut: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const options = presetsFor(insights.session).map((value) => ({
    value,
    label: t(`sessionInsights.range.${value}`),
    testID: `session-insights-range-${value}`,
  }));
  return (
    <View style={styles.rangeBar} testID="prompt-cache-insights-range">
      <Text style={styles.span}>{formatSpan(insights.range.startMs, insights.range.endMs)}</Text>
      <View style={styles.rangeActions}>
        {zoomed ? (
          <Button
            variant="outline"
            size="sm"
            onPress={onZoomOut}
            testID="prompt-cache-insights-zoom-out"
          >
            {t("sessionInsights.range.zoomOut")}
          </Button>
        ) : null}
        {options.length > 1 || zoomed ? (
          <SegmentedControl
            options={options}
            value={view.kind === "preset" ? view.preset : null}
            onValueChange={onPreset}
            size="sm"
            testID="session-insights-range"
          />
        ) : null}
      </View>
    </View>
  );
}

/** What the figures below do not cover, said before they are read. */
function RangeNotes({ insights }: { insights: SessionInsights }): ReactElement | null {
  const { t } = useTranslation();
  const { reading, requestsFromMs, withoutCache, writesInferred } = insights;
  const notes = [
    ...(reading
      ? [
          {
            id: "session-insights-reading",
            text: t("sessionInsights.range.reading", { time: formatMoment(reading.readFromMs) }),
          },
        ]
      : []),
    ...(requestsFromMs === undefined
      ? []
      : [
          {
            id: "session-insights-requests-from",
            text: t("sessionInsights.range.requestsFrom", { time: formatMoment(requestsFromMs) }),
          },
        ]),
    ...(withoutCache
      ? [
          {
            id: "prompt-cache-insights-without-cache",
            text: t("sessionInsights.notes.withoutCache", {
              count: withoutCache.requests,
              models: withoutCache.models.join(", ") || "?",
            }),
          },
        ]
      : []),
    ...(writesInferred
      ? [{ id: "prompt-cache-insights-inferred", text: t("sessionInsights.notes.inferred") }]
      : []),
  ];
  if (notes.length === 0) return null;
  return (
    <View style={styles.notes}>
      {notes.map((note) => (
        <Text key={note.id} style={styles.note} testID={note.id}>
          {note.text}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme: Theme) => ({
  content: {
    gap: theme.spacing[6],
    paddingBottom: theme.spacing[2],
  },
  // The figures still belong to the range before; they stay in place until the new ones arrive.
  stale: {
    opacity: 0.6,
  },
  note: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  notes: {
    gap: theme.spacing[1],
  },
  span: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.medium,
  },
  rangeBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  rangeActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
}));
