// @vitest-environment jsdom

import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { SessionInsights, SessionInsightsTurn } from "@getpaseo/protocol/session-insights";
import { GapsSection, TurnsSection } from "./sections";

vi.hoisted(() => {
  Object.assign(globalThis, { __DEV__: false });
});

vi.mock("react-native-unistyles", () => {
  const scale = new Proxy({}, { get: () => 4 });
  const colors = new Proxy({}, { get: () => "#888" });
  const theme = new Proxy({}, { get: (_, key) => (key === "colors" ? colors : scale) });
  return {
    StyleSheet: {
      create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
    },
    withUnistyles: (component: unknown) => component,
  };
});

vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/segmented-control", async () => {
  const { createElement } = await import("react");
  return {
    SegmentedControl: (props: {
      options: { value: string; label: string; testID: string }[];
      onValueChange: (value: string) => void;
    }) =>
      createElement(
        "div",
        null,
        props.options.map((option) =>
          createElement("button", {
            key: option.value,
            type: "button",
            "data-testid": option.testID,
            onClick: () => props.onValueChange(option.value),
          }),
        ),
      ),
  };
});

afterEach(cleanup);

const GAPS: SessionInsights["gaps"] = [
  { key: "under5m", count: 3, totalMs: 60_000 },
  { key: "under1h", count: 1, totalMs: 900_000 },
  { key: "over1h", count: 0, totalMs: 0 },
];
const STRATEGIES: SessionInsights["strategies"] = [{ key: "5m", totalUsd: 2, covered: 3, gaps: 4 }];

describe("GapsSection", () => {
  it("says which Cache window covers each gap for an agent with warm-up", () => {
    const { container } = render(<GapsSection gaps={GAPS} strategies={STRATEGIES} windowAdvice />);
    expect(container.textContent).toContain("Only warm-up keeps these warm");
    expect(container.textContent).toContain("warm for 3 of 4");
  });

  it("leaves window and warm-up advice out for a provider without them (Codex, OpenCode)", () => {
    const { container } = render(
      <GapsSection gaps={GAPS} strategies={STRATEGIES} windowAdvice={false} />,
    );
    expect(container.textContent).toContain("Under 5 min");
    expect(container.textContent).not.toMatch(/warm|window/i);
  });
});

describe("TurnsSection", () => {
  const turn = (minute: number, extra: Partial<SessionInsightsTurn>): SessionInsightsTurn => ({
    startMs: minute * 60_000,
    endMs: minute * 60_000 + 30_000,
    requests: 1,
    actions: 1,
    misses: 0,
    addedTokens: 1_000,
    contextTokens: 50_000,
    ...extra,
  });
  const long = turn(1, { prompt: "Long", endMs: 40 * 60_000 });
  const hungry = turn(50, { prompt: "Hungry", addedTokens: 90_000 });

  it("ranks by length first and by added context when asked", () => {
    const { container, getByTestId } = render(<TurnsSection turns={[hungry, long]} />);
    const order = () =>
      container.textContent!.indexOf("Long") < container.textContent!.indexOf("Hungry");
    expect(order()).toBe(true);
    fireEvent.click(getByTestId("session-insights-turns-mostContext"));
    expect(order()).toBe(false);
  });

  it("offers no ranking by cost when no turn has a known price", () => {
    const { queryByTestId } = render(<TurnsSection turns={[hungry, long]} />);
    expect(queryByTestId("session-insights-turns-costliest")).toBeNull();
  });
});
