import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AgentInsightsRequestsPayload } from "@getpaseo/client/internal/daemon-client";
import type { SessionInsights, SessionRequestFilter } from "@getpaseo/protocol/session-insights";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { PRESET_MS, type RangePreset } from "./time-axis";

/** The part of the session on screen: a preset ending at its latest moment, or a zoomed span. */
export type InsightsView =
  | { kind: "preset"; preset: RangePreset }
  | { kind: "span"; fromMs: number; toMs: number };

export interface InsightsSource {
  serverId: string;
  agentId: string;
  /** The session's request count: a new request fetches again, so the window stays live. */
  revision: number;
  cacheWindowMs: number;
  model: string | null;
}

export type InsightsLoad =
  | { kind: "loading" }
  | { kind: "unsupported" }
  | { kind: "empty" }
  | { kind: "error"; message: string }
  /** `current` is false while the figures shown still belong to the range before. */
  | { kind: "ready"; insights: SessionInsights; current: boolean };

function viewBounds(view: InsightsView) {
  if (view.kind === "span") return { fromMs: view.fromMs, toMs: view.toMs };
  return view.preset === "all" ? {} : { lastMs: PRESET_MS[view.preset] };
}

export function useSessionInsights(
  source: InsightsSource,
  view: InsightsView,
  maxSlots: number,
): InsightsLoad {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(source.serverId);
  const supported = useHostFeature(source.serverId, "sessionInsights");
  const query = useFetchQuery<SessionInsights | null, Error>({
    queryKey: [
      "sessionInsights",
      source.serverId,
      source.agentId,
      viewBounds(view),
      maxSlots,
      source.cacheWindowMs,
      source.model,
      source.revision,
    ],
    queryFn: async () => {
      if (!client) throw new Error(t("workspace.terminal.hostDisconnected"));
      const payload = await client.getAgentInsights({
        agentId: source.agentId,
        cacheWindowMs: source.cacheWindowMs,
        ...(source.model ? { model: source.model } : {}),
        ...viewBounds(view),
        maxSlots,
        utcOffsetMinutes: -new Date().getTimezoneOffset(),
      });
      if (payload.error) throw new Error(payload.error);
      return payload.insights;
    },
    enabled: Boolean(client && supported),
    retry: false,
    dataShape: "value",
    // The key carries the request count; this only spares a reopen within the same minute.
    staleTimeMs: 60_000,
    // The host answers with the newest part of a long chat first. Each ask reads further back.
    refetchInterval: (state) => (state.state.data?.reading ? 200 : false),
  });
  // A new range or request changes the key; the last figures stay until its own arrive.
  const [shown, setShown] = useState<SessionInsights | null>(null);
  useEffect(() => {
    if (query.data) setShown(query.data);
  }, [query.data]);
  if (!supported) return { kind: "unsupported" };
  if (query.isError) return { kind: "error", message: query.error.message };
  if (query.data === null) return { kind: "empty" };
  const insights = query.data ?? shown;
  if (!insights) return { kind: "loading" };
  return { kind: "ready", insights, current: query.data !== undefined };
}

export function useSessionRequests(
  source: InsightsSource,
  range: { fromMs: number; toMs: number | undefined },
  filter: SessionRequestFilter,
  limit: number,
): AgentInsightsRequestsPayload | undefined {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(source.serverId);
  const query = useFetchQuery<AgentInsightsRequestsPayload, Error>({
    queryKey: [
      "sessionInsightsRequests",
      source.serverId,
      source.agentId,
      range,
      filter,
      limit,
      source.cacheWindowMs,
      source.revision,
    ],
    queryFn: async () => {
      if (!client) throw new Error(t("workspace.terminal.hostDisconnected"));
      const payload = await client.listAgentInsightsRequests({
        agentId: source.agentId,
        cacheWindowMs: source.cacheWindowMs,
        fromMs: range.fromMs,
        ...(range.toMs === undefined ? {} : { toMs: range.toMs }),
        filter,
        limit,
      });
      if (payload.error) throw new Error(payload.error);
      return payload;
    },
    enabled: Boolean(client),
    retry: false,
    dataShape: "list",
    staleTimeMs: 60_000,
  });
  return query.data;
}
