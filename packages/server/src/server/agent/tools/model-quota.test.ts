import { describe, expect, test } from "vitest";
import type { TargetUsageReport } from "../../plugins/usage-sources/index.js";
import type { GatewayQuotaAccount } from "../gateway/quota.js";
import { buildModelQuota, ModelQuotaSchema } from "./model-quota.js";

const SOON = "2026-12-22T12:00:00Z";
const LATER = "2026-12-25T12:00:00Z";

function gatewayAccount(
  name: string,
  overrides: Partial<GatewayQuotaAccount> = {},
): GatewayQuotaAccount {
  return { provider: "claude", name, type: "oauth", inCooldown: false, windows: [], ...overrides };
}

function hostReport(
  windows: { id: string; label: string; usedPct: number; resetsAt?: string }[],
): TargetUsageReport {
  return {
    id: "claude:a",
    status: "ready",
    stale: false,
    entry: {
      id: "claude:a",
      sourceId: "claude",
      sourceLabel: "Claude",
      account: { label: "Host login" },
      fetchedAt: SOON,
      successfulAt: SOON,
      report: { status: "available", planLabel: "Max", windows },
    },
  };
}

describe("buildModelQuota", () => {
  test("a routed model reads both sources, and only the gateway's accounts serve it", () => {
    const quota = buildModelQuota({
      model: "claude/opus",
      gateway: {
        supported: true,
        accounts: [
          gatewayAccount("full", { windows: [{ name: "5h", usedPct: 100, resetsAt: SOON }] }),
          gatewayAccount("half", {
            plan: "max",
            windows: [{ name: "7d", usedPct: 50, resetsAt: LATER }],
          }),
        ],
      },
      reports: [hostReport([{ id: "wk", label: "Weekly", usedPct: 5 }])],
    });
    expect(ModelQuotaSchema.parse(quota)).toEqual(quota);
    expect(quota).toMatchObject({ servedBy: "cliproxyapi", status: "available" });
    expect(quota.accounts.map((a) => [a.source, a.account, a.servesModel, a.status])).toEqual([
      ["cliproxyapi", "half", true, "available"],
      ["cliproxyapi", "full", true, "exhausted"],
      ["paseo", "Host login", false, "available"],
    ]);
    expect(quota.accounts[0]).toMatchObject({
      accountType: "oauth",
      plan: "max",
      windows: [{ name: "7d", usedPct: 50, remainingPct: 50, resetsAt: LATER }],
    });
  });

  test("every serving account blocked: exhausted until the first one is back", () => {
    const quota = buildModelQuota({
      model: "claude/opus",
      gateway: {
        supported: true,
        accounts: [
          // Back only once both of its windows reset.
          gatewayAccount("windows", {
            windows: [
              { name: "5h", usedPct: 100, resetsAt: SOON },
              { name: "7d", usedPct: 100, resetsAt: LATER },
            ],
          }),
          gatewayAccount("cooling", { inCooldown: true, cooldownUntil: "2026-12-23T00:00:00Z" }),
        ],
      },
      // The host login has room, but this model does not use it.
      reports: [hostReport([{ id: "wk", label: "Weekly", usedPct: 0 }])],
    });
    expect(quota).toMatchObject({ status: "exhausted", availableAt: "2026-12-23T00:00:00Z" });
    expect(quota.accounts.find((a) => a.account === "windows")).toMatchObject({
      blockedBy: "quota",
      availableAt: LATER,
    });
  });

  test("a login-wide report with one full window is limited, not exhausted", () => {
    const quota = buildModelQuota({
      model: "antigravity/gemini",
      gateway: null,
      reports: [
        hostReport([
          { id: "gemini", label: "Gemini weekly", usedPct: 20 },
          { id: "gpt", label: "GPT weekly", usedPct: 100, resetsAt: LATER },
        ]),
      ],
    });
    expect(quota).toMatchObject({ servedBy: "provider", status: "limited" });
    expect(quota.accounts[0]).toMatchObject({ servesModel: true, plan: "Max" });
  });

  test("says why there is no reading instead of reporting room", () => {
    const failed = buildModelQuota({
      model: "claude/opus",
      gateway: { supported: false, accounts: [], failed: true },
      reports: [],
    });
    expect(failed).toMatchObject({ status: "unknown", note: expect.stringMatching(/not answer/) });
    const pending = buildModelQuota({
      model: "claude/opus",
      gateway: null,
      reports: [{ id: "claude:a", status: "pending", sourceId: "claude", sourceLabel: "Claude" }],
    });
    expect(pending.status).toBe("unknown");
    expect(pending.accounts[0]?.note).toMatch(/Still loading/);
  });
});
