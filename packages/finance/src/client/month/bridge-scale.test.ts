import type { MonthDetail } from "@shepherdjerred/finance/server/ledger/months.ts";
import { describe, expect, it } from "vitest";
import { layOutBridge, monthTitle } from "./bridge-scale.ts";

type Bridge = NonNullable<MonthDetail["bridge"]>;

const BRIDGE: Bridge = {
  start: 1000,
  end: 1150,
  change: 150,
  steps: [
    { id: "pay", amount: 400, parts: [] },
    { id: "spending", amount: -300, parts: [] },
    { id: "investments", amount: 50, parts: [] },
  ],
};

describe("layOutBridge", () => {
  it("joins every bar to the one before it, ending on the last figure", () => {
    const { start, end, bars } = layOutBridge(BRIDGE, 0);
    expect(bars.map((bar) => bar.figure)).toEqual([
      "pay",
      "spending",
      "investments",
    ]);
    let level = start.at;
    for (const bar of bars) {
      expect(bar.from).toBeCloseTo(level);
      level = bar.to;
    }
    expect(level).toBeCloseTo(end.at);
  });

  it("shows a share sale without letting it move the total", () => {
    const { bars } = layOutBridge(BRIDGE, 250);
    const [pay, sale, spending] = bars;
    expect(sale).toMatchObject({ figure: "sale", amount: 250, isMove: true });
    expect(sale?.from).toBe(pay?.to);
    expect(spending?.from).toBe(pay?.to);
  });

  it("keeps everything inside the scale", () => {
    const { bars, start, end } = layOutBridge(BRIDGE, 5000);
    const levels = [start.at, end.at, ...bars.flatMap((b) => [b.from, b.to])];
    expect(Math.min(...levels)).toBeGreaterThan(0);
    expect(Math.max(...levels)).toBeLessThan(1);
  });

  it("draws a month where nothing happened", () => {
    const { start, end } = layOutBridge(
      { start: 10, end: 10, change: 0, steps: [] },
      0,
    );
    expect([start.at, end.at]).toEqual([0.5, 0.5]);
  });
});

it("says plainly what a month did", () => {
  const today = "2030-04-20";
  expect(monthTitle("2030-04", 1234.4, today)).toBe("Up $1,234 in April");
  expect(monthTitle("2029-12", -80, today)).toBe("Down $80 in December 2029");
  expect(monthTitle("2030-03", 0.2, today)).toBe("No change in March");
  expect(monthTitle("2030-01", null, today)).toBe("January");
});
