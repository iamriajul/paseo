import { z } from "zod";
import type { TargetUsageReport } from "../../plugins/usage-sources/index.js";
import type { GatewayQuotaAccount, GatewayQuotaResult } from "../gateway/quota.js";
import { CompactUsageReportSchema, projectCompactUsageReport } from "./usage-projection.js";

const USED_UP_PCT = 100;

/**
 * - available: no window is used up.
 * - limited: a window is used up, but the source reports windows for the whole login, so it may
 *   cover other models only.
 * - exhausted: nothing can be sent until `availableAt`.
 * - unknown: the source has no reading.
 */
const QuotaStatusSchema = z.enum(["available", "limited", "exhausted", "unknown"]);
type QuotaStatus = z.infer<typeof QuotaStatusSchema>;

const QuotaAccountSchema = z.object({
  source: z.enum(["cliproxyapi", "paseo"]),
  servesModel: z.boolean(),
  provider: z.string(),
  account: z.string().optional(),
  accountType: z.enum(["oauth", "api"]).optional(),
  plan: z.string().optional(),
  status: QuotaStatusSchema,
  blockedBy: z.enum(["cooldown", "quota"]).optional(),
  availableAt: z.string().optional(),
  windows: z.array(
    z.object({
      name: z.string(),
      usedPct: z.number().optional(),
      remainingPct: z.number().optional(),
      resetsAt: z.string().optional(),
    }),
  ),
  balances: CompactUsageReportSchema.shape.balances,
  resetCredits: z.array(z.object({ expiresAt: z.string() })).optional(),
  observedAt: z.string().optional(),
  stale: z.boolean().optional(),
  note: z.string().optional(),
});
type QuotaAccount = z.infer<typeof QuotaAccountSchema>;

export const ModelQuotaSchema = z.object({
  model: z.string(),
  servedBy: z.enum(["cliproxyapi", "provider"]),
  status: QuotaStatusSchema,
  availableAt: z.string().optional(),
  accounts: z.array(QuotaAccountSchema),
  note: z.string().optional(),
});
export type ModelQuota = z.infer<typeof ModelQuotaSchema>;

/**
 * One model's quota from both places that know it. A model CLIProxyAPI routes is served by its
 * accounts; the host's own logins are then listed with `servesModel: false`, because launching the
 * model does not spend them. Otherwise the host's logins serve it and there is no gateway part.
 */
export function buildModelQuota(input: {
  model: string;
  /** Null when CLIProxyAPI does not route the model. */
  gateway: GatewayQuotaResult | null;
  reports: readonly TargetUsageReport[];
}): ModelQuota {
  const { gateway } = input;
  const accounts = [
    ...(gateway?.accounts ?? []).map(fromGatewayAccount),
    ...input.reports.map((report) => fromUsageReport(report, gateway === null)),
  ].sort(compareAccounts);
  const serving = accounts.filter((account) => account.servesModel);
  const status = combineStatus(serving);
  const availableAt = status === "exhausted" ? earliest(serving) : undefined;
  const note = describeGap(gateway, serving.length);
  return {
    model: input.model,
    servedBy: gateway ? "cliproxyapi" : "provider",
    status,
    ...(availableAt ? { availableAt } : {}),
    accounts,
    ...(note ? { note } : {}),
  };
}

/** CLIProxyAPI reports the windows that apply to the model asked for, so any full one blocks. */
function fromGatewayAccount(account: GatewayQuotaAccount): QuotaAccount {
  const full = account.windows.filter(isUsedUp);
  const blockedBy = resolveBlock(account.inCooldown, full.length > 0);
  const availableAt =
    blockedBy === "cooldown" ? account.cooldownUntil : latest(full.map((entry) => entry.resetsAt));
  return {
    source: "cliproxyapi",
    servesModel: true,
    provider: account.providerName ?? account.provider,
    ...(account.name ? { account: account.name } : {}),
    accountType: account.type,
    ...(account.plan ? { plan: account.plan } : {}),
    status: resolveGatewayStatus(account, blockedBy !== undefined),
    ...(blockedBy ? { blockedBy } : {}),
    ...(blockedBy && availableAt ? { availableAt } : {}),
    windows: account.windows.map((entry) => toWindow(entry)),
    ...(account.resetCredits ? { resetCredits: account.resetCredits } : {}),
    ...(account.windowsObservedAt ? { observedAt: account.windowsObservedAt } : {}),
  };
}

function resolveBlock(inCooldown: boolean, usedUp: boolean): "cooldown" | "quota" | undefined {
  if (inCooldown) return "cooldown";
  return usedUp ? "quota" : undefined;
}

/** An API-key account has no windows and serves until it is refused. */
function resolveGatewayStatus(account: GatewayQuotaAccount, blocked: boolean): QuotaStatus {
  if (blocked) return "exhausted";
  return account.windows.length > 0 || account.type === "api" ? "available" : "unknown";
}

function fromUsageReport(report: TargetUsageReport, servesModel: boolean): QuotaAccount {
  const usage = projectCompactUsageReport(report);
  const windows = usage.windows ?? [];
  const full = windows.filter(isUsedUp);
  const status = resolveReportStatus(windows.length, full.length);
  const availableAt =
    status === "exhausted" ? latest(full.map((entry) => entry.resetsAt)) : undefined;
  const observedAt = usage.observedAt ?? usage.successfulAt ?? usage.lastSuccessfulAt;
  const note = describeReport(usage);
  return {
    source: "paseo",
    servesModel,
    provider: usage.sourceLabel,
    ...(usage.account ? { account: usage.account } : {}),
    ...(usage.planLabel ? { plan: usage.planLabel } : {}),
    status,
    ...(full.length > 0 ? { blockedBy: "quota" as const } : {}),
    ...(availableAt ? { availableAt } : {}),
    windows: windows.map((entry) => toWindow({ ...entry, name: entry.label })),
    ...(usage.balances ? { balances: usage.balances } : {}),
    ...(observedAt ? { observedAt } : {}),
    ...(usage.stale || usage.status === "error" ? { stale: true } : {}),
    ...(note ? { note } : {}),
  };
}

function resolveReportStatus(total: number, full: number): QuotaStatus {
  if (total === 0) return "unknown";
  if (full === 0) return "available";
  return full === total ? "exhausted" : "limited";
}

function describeReport(usage: z.infer<typeof CompactUsageReportSchema>): string | undefined {
  switch (usage.status) {
    case "available":
      return undefined;
    case "pending":
      return "Still loading. Call again in a few seconds.";
    case "not_fetched":
      return "This source loads only when the user refreshes it.";
    case "unavailable":
      return "The login cannot report usage.";
    case "error":
      return usage.error ?? "The last refresh failed.";
  }
}

function describeGap(gateway: GatewayQuotaResult | null, serving: number): string | undefined {
  if (gateway?.failed) return "CLIProxyAPI did not answer the quota request.";
  if (gateway && !gateway.supported) return "This CLIProxyAPI version does not report quota.";
  if (gateway && serving === 0) return "No CLIProxyAPI account serves this model.";
  if (serving === 0) return "No usage source on this host covers this model's provider.";
  return undefined;
}

function combineStatus(accounts: readonly QuotaAccount[]): QuotaStatus {
  for (const status of ["available", "limited", "unknown", "exhausted"] as const) {
    if (accounts.some((account) => account.status === status)) return status;
  }
  return "unknown";
}

const STATUS_ORDER: Record<QuotaStatus, number> = {
  available: 0,
  limited: 1,
  unknown: 2,
  exhausted: 3,
};

/** Accounts that serve the model first, then the ones with the most left. */
function compareAccounts(left: QuotaAccount, right: QuotaAccount): number {
  if (left.servesModel !== right.servesModel) return left.servesModel ? -1 : 1;
  const byStatus = STATUS_ORDER[left.status] - STATUS_ORDER[right.status];
  return byStatus || worstUsedPct(left) - worstUsedPct(right);
}

function worstUsedPct(account: QuotaAccount): number {
  return Math.max(-1, ...account.windows.map((entry) => entry.usedPct ?? -1));
}

function isUsedUp(entry: { usedPct?: number | null }): boolean {
  return entry.usedPct != null && entry.usedPct >= USED_UP_PCT;
}

function toWindow(entry: {
  name: string;
  usedPct?: number | null;
  remainingPct?: number | null;
  resetsAt?: string | null;
}): QuotaAccount["windows"][number] {
  const { usedPct } = entry;
  const remainingPct = entry.remainingPct ?? (usedPct == null ? null : Math.max(0, 100 - usedPct));
  return {
    name: entry.name,
    ...(usedPct == null ? {} : { usedPct }),
    ...(remainingPct === null ? {} : { remainingPct }),
    ...(entry.resetsAt ? { resetsAt: entry.resetsAt } : {}),
  };
}

function latest(times: readonly (string | null | undefined)[]): string | undefined {
  return sortTimes(times).at(-1);
}

/** When the first account serves again. */
function earliest(accounts: readonly QuotaAccount[]): string | undefined {
  return sortTimes(accounts.map((account) => account.availableAt))[0];
}

function sortTimes(times: readonly (string | null | undefined)[]): string[] {
  return times
    .filter((time): time is string => Boolean(time) && !Number.isNaN(Date.parse(time!)))
    .sort((left, right) => Date.parse(left) - Date.parse(right));
}
