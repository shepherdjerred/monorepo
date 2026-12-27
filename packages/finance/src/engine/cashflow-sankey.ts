/**
 * Internal helpers for cash-flow trailing windows and Sankey graph assembly.
 * Pure TypeScript — zero DB, DOM, or React dependencies.
 */

import type { CategoryType } from "./budget-types.ts";
import type { Cents } from "./money.ts";

export type CashFlowTransaction = {
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents; // positive = inflow, negative = outflow
  readonly categoryId: string | null;
  readonly categoryName: string;
  readonly categoryType: CategoryType;
  readonly groupName: string;
  readonly merchantName: string;
  readonly isTransfer?: boolean;
  readonly isHidden?: boolean;
  readonly isSplitParent?: boolean;
};

export type SankeyNodeKind =
  | "income_source"
  | "deficit"
  | "total_income"
  | "expense_group"
  | "expense_category"
  | "net_savings";

export type SankeyNode = {
  readonly id: string;
  readonly label: string;
  readonly kind: SankeyNodeKind;
  readonly amountCents: Cents;
};

export type SankeyLink = {
  readonly source: string;
  readonly target: string;
  readonly amountCents: Cents;
};

export function isIncludedCashFlowTx(tx: CashFlowTransaction): boolean {
  return (
    tx.isTransfer !== true &&
    tx.isHidden !== true &&
    tx.isSplitParent !== true &&
    tx.categoryType !== "transfer"
  );
}

export type TrailingWindows = {
  readonly trailing3: ReadonlySet<string>;
  readonly trailing6: ReadonlySet<string>;
  readonly trailing12: ReadonlySet<string>;
};

export function buildTrailingWindows(
  targetMonth: string,
  shiftMonth: (month: string, delta: number) => string,
): TrailingWindows {
  const trailing3 = new Set<string>();
  const trailing6 = new Set<string>();
  const trailing12 = new Set<string>();

  for (let i = 1; i <= 12; i += 1) {
    const m = shiftMonth(targetMonth, -i);
    trailing12.add(m);
    if (i <= 6) trailing6.add(m);
    if (i <= 3) trailing3.add(m);
  }
  return { trailing3, trailing6, trailing12 };
}

export type CategoryWindowAcc = {
  categoryName: string;
  current: Cents;
  sum3: Cents;
  sum6: Cents;
  sum12: Cents;
};

export function accumulateCategoryWindows(
  transactions: readonly CashFlowTransaction[],
  targetMonth: string,
  windows: TrailingWindows,
): Map<string, CategoryWindowAcc> {
  const byCategory = new Map<string, CategoryWindowAcc>();

  for (const tx of transactions) {
    if (!isIncludedCashFlowTx(tx) || tx.categoryType !== "expense") continue;
    const txMonth = tx.date.slice(0, 7);
    const inCurrent = txMonth === targetMonth;
    if (!inCurrent && !windows.trailing12.has(txMonth)) continue;

    const key = tx.categoryId ?? `uncategorized:${tx.categoryName}`;
    const acc = byCategory.get(key) ?? {
      categoryName: tx.categoryName,
      current: 0n,
      sum3: 0n,
      sum6: 0n,
      sum12: 0n,
    };
    const spent = -tx.amountCents;
    if (inCurrent) acc.current += spent;
    if (windows.trailing3.has(txMonth)) acc.sum3 += spent;
    if (windows.trailing6.has(txMonth)) acc.sum6 += spent;
    if (windows.trailing12.has(txMonth)) acc.sum12 += spent;
    byCategory.set(key, acc);
  }

  return byCategory;
}

export function sortByAmountDesc(
  a: [string, Cents],
  b: [string, Cents],
): number {
  if (b[1] !== a[1]) return b[1] > a[1] ? 1 : -1;
  return a[0].localeCompare(b[0]);
}

export type SankeyGroupBucket = {
  readonly groupName: string;
  readonly total: Cents;
  readonly categories: [string, Cents][];
};

export function buildSortedExpenseGroups(
  expenseByGroup: ReadonlyMap<string, ReadonlyMap<string, Cents>>,
): SankeyGroupBucket[] {
  const groupTotals: SankeyGroupBucket[] = [];

  for (const [groupName, categoryMap] of expenseByGroup) {
    const positiveCategories = [...categoryMap.entries()]
      .filter(([, amount]) => amount > 0n)
      .toSorted(sortByAmountDesc);

    let total = 0n;
    for (const [, amount] of positiveCategories) total += amount;
    if (total > 0n) {
      groupTotals.push({ groupName, total, categories: positiveCategories });
    }
  }

  return groupTotals.toSorted((a, b) => {
    if (b.total !== a.total) return b.total > a.total ? 1 : -1;
    return a.groupName.localeCompare(b.groupName);
  });
}

export function appendExpenseGroupNodes(
  groupTotals: readonly SankeyGroupBucket[],
  nodes: SankeyNode[],
  links: SankeyLink[],
): void {
  for (const group of groupTotals) {
    const groupId = `group:${group.groupName}`;
    nodes.push({
      id: groupId,
      label: group.groupName,
      kind: "expense_group",
      amountCents: group.total,
    });
    links.push({
      source: "hub:total_income",
      target: groupId,
      amountCents: group.total,
    });

    for (const [categoryName, amount] of group.categories) {
      const categoryId = `category:${group.groupName}:${categoryName}`;
      nodes.push({
        id: categoryId,
        label: categoryName,
        kind: "expense_category",
        amountCents: amount,
      });
      links.push({ source: groupId, target: categoryId, amountCents: amount });
    }
  }
}
