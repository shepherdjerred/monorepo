/** Years of money, month by month, without passing off holes as zeros. */

import { aiKind } from "./spending.ts";
import {
  ledgerCoverage,
  type LedgerCoverage,
  type MonthCoverage,
} from "@shepherdjerred/finance/engine/coverage.ts";
import { totalFlows } from "@shepherdjerred/finance/engine/flows.ts";
import {
  type Cents,
  divideRoundHalfUp,
  sumCents,
} from "@shepherdjerred/finance/engine/money.ts";
import { shiftYearMonth } from "@shepherdjerred/finance/engine/months.ts";
import { centsToDollars } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { FinancePrismaClient } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { type LedgerFlow, loadLedgerFlows } from "./flows.ts";
import type { MonthReports, MonthSummary } from "./months.ts";

export type Figures = {
  readonly income: number;
  readonly equitySale: number;
  readonly spending: number;
  /** Income minus spending. */
  readonly kept: number;
  readonly keptWithEquity: number;
  readonly rateBps: number | null;
  readonly rateWithEquityBps: number | null;
};

export type TrendMonth = Omit<MonthSummary, "change"> & {
  readonly coverage: MonthCoverage;
  /** Null when nothing was recorded. */
  readonly figures: Figures | null;
};

export type TrendCategory = {
  readonly name: string;
  /** Per complete month in range. Null when there is none. */
  readonly breakdown?: readonly { label: string; amount: number }[];
  readonly average: number | null;
  /** In step with `months`; null where nothing was recorded. */
  readonly byMonth: readonly (number | null)[];
};

export type TrendYear = {
  readonly year: string;
  /** Months the figures cover, oldest first. */
  readonly months: readonly string[];
  /** The figures are from incomplete months, so they are too low. */
  readonly isPartial: boolean;
  readonly figures: Figures;
};

/** A year against the one before, over the months both have in full. */
export type YearComparison = {
  readonly year: string;
  readonly against: string;
  readonly months: readonly string[]; // of `year`
  readonly now: Figures;
  readonly before: Figures;
  /** Biggest difference first. */
  readonly categories: readonly {
    readonly name: string;
    readonly now: number;
    readonly before: number;
  }[];
};

export type Trends = {
  readonly today: string;
  readonly coverage: Omit<LedgerCoverage, "of">;
  /** The months in range, oldest first, the current one last. */
  readonly months: readonly TrendMonth[];
  /** A usual month: the average of the complete ones in range. */
  readonly usual: { readonly months: number; readonly figures: Figures } | null;
  readonly categories: readonly TrendCategory[];
  readonly years: readonly TrendYear[];
  readonly comparisons: readonly YearComparison[];
};

export type TrendReports = {
  /** `range` counts the months before the current one; null is all of them. */
  readonly get: (range: number | null) => Promise<Trends>;
};

type FlowsByMonth = ReadonlyMap<string, readonly LedgerFlow[]>;

function toFigures(flows: readonly LedgerFlow[], months = 1n): Figures {
  const totals = totalFlows(flows);
  const share = (cents: Cents) =>
    centsToDollars(divideRoundHalfUp(cents, months));
  return {
    income: share(totals.incomeCents),
    equitySale: share(totals.equitySaleCents),
    spending: share(totals.spendingCents),
    kept: share(totals.savedCents),
    keptWithEquity: share(totals.savedWithEquityCents),
    rateBps: totals.savingsRateBps,
    rateWithEquityBps: totals.savingsRateWithEquityBps,
  };
}

function flowsIn(
  byMonth: FlowsByMonth,
  months: readonly string[],
): readonly LedgerFlow[] {
  return months.flatMap((month) => byMonth.get(month) ?? []);
}

function spentByCategory(
  flows: readonly LedgerFlow[],
): ReadonlyMap<string, Cents> {
  const groups = Map.groupBy(
    flows.filter((flow) => flow.flow === "spending"),
    (flow) => flow.categoryName,
  );
  return new Map(
    [...groups].map(([name, rows]) => [
      name,
      -sumCents(rows.map((row) => row.amountCents)),
    ]),
  );
}

function toCategories(
  byMonth: FlowsByMonth,
  months: readonly string[],
  complete: readonly string[],
): readonly TrendCategory[] {
  const inRange = flowsIn(byMonth, months);
  const all = spentByCategory(inRange);
  const ai = Map.groupBy(
    inRange.filter(
      (row) => row.flow === "spending" && row.categoryName === "AI",
    ),
    (row) =>
      aiKind(
        [
          row.merchantName,
          row.originalStatement,
          ...(row.receiptSubjects ?? []),
        ].join(" "),
      ),
  );
  const breakdown = [...ai].map(([label, rows]) => ({
    label,
    amount: centsToDollars(-sumCents(rows.map((r) => r.amountCents))),
  }));
  const inComplete = spentByCategory(flowsIn(byMonth, complete));
  const monthly = months.map((month) => {
    const flows = byMonth.get(month);
    return flows === undefined ? null : spentByCategory(flows);
  });
  return [...all]
    .toSorted(
      ([nameA, a], [nameB, b]) =>
        Number((inComplete.get(nameB) ?? 0n) - (inComplete.get(nameA) ?? 0n)) ||
        Number(b - a),
    )
    .map(([name]) => ({
      name,
      ...(name === "AI" ? { breakdown } : {}),
      average:
        complete.length === 0
          ? null
          : centsToDollars(
              divideRoundHalfUp(
                inComplete.get(name) ?? 0n,
                BigInt(complete.length),
              ),
            ),
      byMonth: monthly.map((spent) =>
        spent === null ? null : centsToDollars(spent.get(name) ?? 0n),
      ),
    }));
}

function toYears(
  byMonth: FlowsByMonth,
  coverage: LedgerCoverage,
  months: readonly string[],
): readonly TrendYear[] {
  const years = Map.groupBy(months, (month) => month.slice(0, 4));
  return [...years].flatMap(([year, inYear]) => {
    const complete = inYear.filter(
      (month) => coverage.of(month) === "complete",
    );
    // Without a single complete month, say what there is and that it is not all.
    const used =
      complete.length > 0
        ? complete
        : inYear.filter((month) => coverage.of(month) === "partial");
    return used.length === 0
      ? []
      : [
          {
            year,
            months: used,
            isPartial: complete.length === 0,
            figures: toFigures(flowsIn(byMonth, used)),
          },
        ];
  });
}

function compareCategories(
  now: readonly LedgerFlow[],
  before: readonly LedgerFlow[],
): YearComparison["categories"] {
  const spentNow = spentByCategory(now);
  const spentBefore = spentByCategory(before);
  const names = new Set([...spentNow.keys(), ...spentBefore.keys()]);
  return [...names]
    .map((name) => ({
      name,
      now: centsToDollars(spentNow.get(name) ?? 0n),
      before: centsToDollars(spentBefore.get(name) ?? 0n),
    }))
    .toSorted(
      (a, b) => Math.abs(b.now - b.before) - Math.abs(a.now - a.before),
    );
}

function toComparisons(
  byMonth: FlowsByMonth,
  coverage: LedgerCoverage,
  months: readonly string[],
): readonly YearComparison[] {
  const both = months.filter(
    (month) =>
      coverage.of(month) === "complete" &&
      coverage.of(shiftYearMonth(month, -12)) === "complete",
  );
  return [...Map.groupBy(both, (month) => month.slice(0, 4))]
    .map(([year, shared]) => {
      const now = flowsIn(byMonth, shared);
      const before = flowsIn(
        byMonth,
        shared.map((month) => shiftYearMonth(month, -12)),
      );
      return {
        year,
        against: String(Number(year) - 1),
        months: shared,
        now: toFigures(now),
        before: toFigures(before),
        categories: compareCategories(now, before),
      };
    })
    .toReversed();
}

export function createTrendReports(
  prisma: FinancePrismaClient,
  monthReports: MonthReports,
): TrendReports {
  return {
    async get(range) {
      const [list, allFlows] = await Promise.all([
        monthReports.list(),
        loadLedgerFlows(prisma),
      ]);
      // Moving money says nothing about whether spending was recorded.
      const flows = allFlows.filter(
        (flow) =>
          (flow.flow === "income" ||
            flow.flow === "equity_sale" ||
            flow.flow === "spending") &&
          (flow.reportingMonth ?? flow.date.slice(0, 7)) <= list.currentMonth,
      );
      const byMonth = Map.groupBy(
        flows,
        (flow) => flow.reportingMonth ?? flow.date.slice(0, 7),
      );
      const allMonths = list.months.map(({ month }) => month);
      const { of, ...coverage } = ledgerCoverage(flows, allMonths);
      const full = { of, ...coverage };
      const shown =
        range === null ? list.months : list.months.slice(-(range + 1));
      const months = shown.map(({ month }) => month);
      const complete = months.filter((month) => of(month) === "complete");
      return {
        today: list.today,
        coverage,
        months: shown.map(({ month, netWorth, owned, owed }) => {
          const inMonth = byMonth.get(month);
          return {
            month,
            netWorth,
            owned,
            owed,
            coverage: of(month),
            figures: inMonth === undefined ? null : toFigures(inMonth),
          };
        }),
        usual:
          complete.length === 0
            ? null
            : {
                months: complete.length,
                figures: toFigures(
                  flowsIn(byMonth, complete),
                  BigInt(complete.length),
                ),
              },
        categories: toCategories(byMonth, months, complete),
        years: toYears(byMonth, full, allMonths).toReversed(),
        comparisons: toComparisons(byMonth, full, allMonths),
      };
    },
  };
}
