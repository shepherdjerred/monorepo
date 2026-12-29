/**
 * Cash-flow analytics: Income vs. Expenses, Savings Rate, 3m/6m/12m trailing averages,
 * Top Merchants, and conservative Cash-Flow Sankey graph computation.
 * Pure TypeScript — zero DB, DOM, or React dependencies.
 */

import {
  accumulateCategoryWindows,
  appendExpenseGroupNodes,
  buildSortedExpenseGroups,
  buildTrailingWindows,
  type CashFlowTransaction,
  isIncludedCashFlowTx,
  type SankeyLink,
  type SankeyNode,
  sortByAmountDesc,
} from "./cashflow-sankey.ts";
import { type Cents, divideRoundHalfUp, ratioBps } from "./money.ts";

export type CashFlowSummary = {
  readonly totalIncomeCents: Cents;
  readonly totalExpenseCents: Cents;
  readonly netSavingsCents: Cents;
  readonly savingsRateBps: number;
};

export type CategoryTrailingAverage = {
  readonly categoryId: string;
  readonly categoryName: string;
  readonly currentMonthCents: Cents;
  readonly avg3mCents: Cents;
  readonly avg6mCents: Cents;
  readonly avg12mCents: Cents;
  readonly deltaVs3mCents: Cents;
  readonly deltaVs6mCents: Cents;
  readonly deltaVs12mCents: Cents;
};

export type TopMerchantSummary = {
  readonly merchantName: string;
  readonly totalSpentCents: Cents;
  readonly transactionCount: number;
  readonly averageCents: Cents;
};

export type CashFlowSankey = {
  readonly totalInflowCents: Cents;
  readonly totalOutflowCents: Cents;
  readonly netSavingsCents: Cents;
  readonly deficitCents: Cents;
  readonly nodes: readonly SankeyNode[];
  readonly links: readonly SankeyLink[];
};

/** Shifts a YYYY-MM month by `deltaMonths` (positive or negative). */
export function shiftYearMonth(month: string, deltaMonths: number): string {
  const parts = month.split("-");
  const year = Number(parts[0]);
  const monthNum = Number(parts[1]);
  if (!Number.isInteger(year) || !Number.isInteger(monthNum)) {
    throw new RangeError(`Invalid YYYY-MM month: "${month}"`);
  }
  const totalMonths = year * 12 + (monthNum - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth + 1).padStart(2, "0")}`;
}

export function computeCashFlowSummary(
  transactions: readonly CashFlowTransaction[],
): CashFlowSummary {
  let totalIncomeCents = 0n;
  let totalExpenseCents = 0n;

  for (const tx of transactions) {
    if (!isIncludedCashFlowTx(tx)) continue;
    if (tx.categoryType === "income") {
      totalIncomeCents += tx.amountCents;
    } else {
      totalExpenseCents += -tx.amountCents;
    }
  }

  const netSavingsCents = totalIncomeCents - totalExpenseCents;
  return {
    totalIncomeCents,
    totalExpenseCents,
    netSavingsCents,
    savingsRateBps: ratioBps(netSavingsCents, totalIncomeCents),
  };
}

export function computeCategoryTrailingAverages(
  transactions: readonly CashFlowTransaction[],
  targetMonth: string,
): CategoryTrailingAverage[] {
  const windows = buildTrailingWindows(targetMonth, shiftYearMonth);
  const byCategory = accumulateCategoryWindows(
    transactions,
    targetMonth,
    windows,
  );

  const results: CategoryTrailingAverage[] = [];
  for (const [categoryId, acc] of byCategory) {
    const avg3mCents = divideRoundHalfUp(acc.sum3, 3n);
    const avg6mCents = divideRoundHalfUp(acc.sum6, 6n);
    const avg12mCents = divideRoundHalfUp(acc.sum12, 12n);
    results.push({
      categoryId,
      categoryName: acc.categoryName,
      currentMonthCents: acc.current,
      avg3mCents,
      avg6mCents,
      avg12mCents,
      deltaVs3mCents: acc.current - avg3mCents,
      deltaVs6mCents: acc.current - avg6mCents,
      deltaVs12mCents: acc.current - avg12mCents,
    });
  }

  return results.toSorted((a, b) => {
    if (b.currentMonthCents !== a.currentMonthCents) {
      return b.currentMonthCents > a.currentMonthCents ? 1 : -1;
    }
    return a.categoryName.localeCompare(b.categoryName);
  });
}

export function computeTopMerchants(
  transactions: readonly CashFlowTransaction[],
  limit = 10,
): TopMerchantSummary[] {
  const byMerchant = new Map<string, { spent: Cents; count: number }>();

  for (const tx of transactions) {
    if (!isIncludedCashFlowTx(tx) || tx.categoryType !== "expense") continue;
    const spent = -tx.amountCents;
    if (spent <= 0n) continue;
    const existing = byMerchant.get(tx.merchantName);
    if (existing === undefined) {
      byMerchant.set(tx.merchantName, { spent, count: 1 });
    } else {
      existing.spent += spent;
      existing.count += 1;
    }
  }

  const list: TopMerchantSummary[] = [];
  for (const [merchantName, agg] of byMerchant) {
    list.push({
      merchantName,
      totalSpentCents: agg.spent,
      transactionCount: agg.count,
      averageCents: divideRoundHalfUp(agg.spent, BigInt(agg.count)),
    });
  }

  return list
    .toSorted((a, b) => {
      if (b.totalSpentCents !== a.totalSpentCents) {
        return b.totalSpentCents > a.totalSpentCents ? 1 : -1;
      }
      return a.merchantName.localeCompare(b.merchantName);
    })
    .slice(0, Math.max(0, limit));
}

export function buildCashFlowSankey(
  transactions: readonly CashFlowTransaction[],
): CashFlowSankey {
  const incomeByCategory = new Map<string, Cents>();
  const expenseByGroup = new Map<string, Map<string, Cents>>();

  let totalInflowCents = 0n;
  let totalOutflowCents = 0n;

  for (const tx of transactions) {
    if (!isIncludedCashFlowTx(tx)) continue;

    if (tx.categoryType === "income") {
      totalInflowCents += tx.amountCents;
      incomeByCategory.set(
        tx.categoryName,
        (incomeByCategory.get(tx.categoryName) ?? 0n) + tx.amountCents,
      );
    } else {
      const spent = -tx.amountCents;
      totalOutflowCents += spent;
      const groupMap =
        expenseByGroup.get(tx.groupName) ?? new Map<string, Cents>();
      groupMap.set(
        tx.categoryName,
        (groupMap.get(tx.categoryName) ?? 0n) + spent,
      );
      expenseByGroup.set(tx.groupName, groupMap);
    }
  }

  const netSavingsCents = totalInflowCents - totalOutflowCents;
  const deficitCents = netSavingsCents < 0n ? -netSavingsCents : 0n;
  const hubThroughputCents =
    totalInflowCents >= totalOutflowCents
      ? totalInflowCents
      : totalOutflowCents;

  const nodes: SankeyNode[] = [];
  const links: SankeyLink[] = [];

  for (const [name, amount] of [...incomeByCategory.entries()].toSorted(
    sortByAmountDesc,
  )) {
    if (amount <= 0n) continue;
    const id = `income:${name}`;
    nodes.push({ id, label: name, kind: "income_source", amountCents: amount });
    links.push({ source: id, target: "hub:total_income", amountCents: amount });
  }

  if (deficitCents > 0n) {
    nodes.push({
      id: "income:deficit",
      label: "Savings Drawdown / Deficit",
      kind: "deficit",
      amountCents: deficitCents,
    });
    links.push({
      source: "income:deficit",
      target: "hub:total_income",
      amountCents: deficitCents,
    });
  }

  nodes.push({
    id: "hub:total_income",
    label: "Total Cash Flow",
    kind: "total_income",
    amountCents: hubThroughputCents,
  });

  appendExpenseGroupNodes(
    buildSortedExpenseGroups(expenseByGroup),
    nodes,
    links,
  );

  if (netSavingsCents > 0n) {
    nodes.push({
      id: "savings:net",
      label: "Net Savings",
      kind: "net_savings",
      amountCents: netSavingsCents,
    });
    links.push({
      source: "hub:total_income",
      target: "savings:net",
      amountCents: netSavingsCents,
    });
  }

  return {
    totalInflowCents,
    totalOutflowCents,
    netSavingsCents,
    deficitCents,
    nodes,
    links,
  };
}
