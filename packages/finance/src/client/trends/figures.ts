/** Reading trends: with or without RSU sales, and which months to draw. */

import {
  longMonth,
  plural,
  shortMonth,
} from "@shepherdjerred/finance/client/format.ts";
import { shiftYearMonth } from "@shepherdjerred/finance/engine/months.ts";
import type {
  Figures,
  Trends,
} from "@shepherdjerred/finance/server/ledger/trends.ts";

export type Money = {
  readonly income: number;
  readonly spending: number;
  readonly kept: number;
  readonly rateBps: number | null;
};

/** Selling shares is not pay, so it only counts when a person asks for it. */
export function moneyOf(figures: Figures, withSales: boolean): Money {
  const { income, equitySale, spending } = figures;
  return withSales
    ? {
        income: income + equitySale,
        spending,
        kept: figures.keptWithEquity,
        rateBps: figures.rateWithEquityBps,
      }
    : { income, spending, kept: figures.kept, rateBps: figures.rateBps };
}

/** How many months at the start of the range have only some accounts. */
export function incompleteCount({ months, coverage }: Trends): number {
  const { completeFrom } = coverage;
  if (completeFrom === null) return months.length;
  const first = months.findIndex(({ month }) => month >= completeFrom);
  return first === -1 ? months.length : first;
}

/** Why early months are shaded, or null when none in range are. */
export function incompleteNote(trends: Trends): string | null {
  if (incompleteCount(trends) === 0) return null;
  const { accounts, startedBefore, completeFrom } = trends.coverage;
  return completeFrom === null
    ? "Most accounts have no history yet, so every month is incomplete."
    : `Before ${longMonth(completeFrom, trends.today)}, only ${String(startedBefore)} of ${plural(accounts, "account")} ${startedBefore === 1 ? "has" : "have"} transactions. Those months are shaded and look lower than they were. They are left out of averages and comparisons.`;
}

/** "January to November", or each run of months when there are holes. */
export function monthRuns(months: readonly string[]): string {
  const runs: { first: string; last: string }[] = [];
  for (const month of months) {
    const run = runs.at(-1);
    if (run !== undefined && isNextMonth(run.last, month)) run.last = month;
    else runs.push({ first: month, last: month });
  }
  return runs
    .map(({ first, last }) =>
      first === last
        ? shortMonth(first)
        : `${shortMonth(first)} to ${shortMonth(last)}`,
    )
    .join(", ");
}

function isNextMonth(earlier: string, later: string): boolean {
  return shiftYearMonth(earlier, 1) === later;
}
