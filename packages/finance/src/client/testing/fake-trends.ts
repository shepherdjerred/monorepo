/** Made-up years of money for browser tests. */

import type {
  Figures,
  TrendMonth,
  Trends,
} from "@shepherdjerred/finance/server/ledger/trends.ts";

function figures(income: number, spending: number): Figures {
  const kept = income - spending;
  const rateBps = Math.round((kept / income) * 1e4);
  return {
    income,
    equitySale: 0,
    spending,
    kept,
    keptWithEquity: kept,
    rateBps,
    rateWithEquityBps: rateBps,
  };
}

function coverageOf(index: number): TrendMonth["coverage"] {
  if (index === 1) return "missing";
  if (index < 4) return "partial";
  return index === 27 ? "current" : "complete";
}

export function trendsOf(today: string, range: number | null): Trends {
  const all = Array.from({ length: 28 }, (_item, index): TrendMonth => {
    const coverage = coverageOf(index);
    return {
      month: `${String(2028 + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, "0")}`,
      netWorth: index < 6 ? null : 1000 + index * 50,
      owned: index < 6 ? null : 1400 + index * 50,
      owed: index < 6 ? null : 400,
      coverage,
      figures:
        coverage === "missing" ? null : figures(400, 200 + (index % 5) * 20),
    };
  });
  const months = range === null ? all : all.slice(-(range + 1));
  const spent = (share: number) =>
    months.map((month) =>
      month.figures === null ? null : month.figures.spending * share,
    );
  return {
    today,
    coverage: { accounts: 5, startedBefore: 2, completeFrom: "2028-05" },
    months,
    usual: { months: 12, figures: figures(400, 240) },
    categories: [
      { name: "Groceries", average: 156, byMonth: spent(0.65) },
      { name: "Pets", average: 60, byMonth: spent(0.25) },
      {
        name: "AI",
        average: 24,
        byMonth: spent(0.1),
        breakdown: [
          {
            label: "Subscriptions",
            amount: spent(0.08).reduce<number>((s, x) => s + (x ?? 0), 0),
          },
          {
            label: "API & usage",
            amount: spent(0.02).reduce<number>((s, x) => s + (x ?? 0), 0),
          },
        ],
      },
    ],
    years: [
      {
        year: "2030",
        months: ["2030-01", "2030-02", "2030-03"],
        isPartial: false,
        figures: figures(1200, 700),
      },
      {
        year: "2028",
        months: ["2028-01", "2028-03"],
        isPartial: true,
        figures: figures(800, 90),
      },
    ],
    comparisons: [
      {
        year: "2030",
        against: "2029",
        months: ["2030-01", "2030-02", "2030-03"],
        now: figures(1200, 700),
        before: figures(1100, 600),
        categories: [
          { name: "Groceries", now: 520, before: 440 },
          { name: "Pets", now: 180, before: 160 },
        ],
      },
    ],
  };
}
