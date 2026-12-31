/** Ledger rows with their meaning for cash flow, and the figures built on them. */

import type { AccountType as PrismaAccountType } from "#generated/prisma/client.ts";
import type { CashFlowTransaction } from "@shepherdjerred/finance/engine/cashflow-sankey.ts";
import {
  computeCategoryTrailingAverages,
  shiftYearMonth,
} from "@shepherdjerred/finance/engine/cashflow.ts";
import {
  type AccountKind,
  classifyFlow,
  type FlowType,
} from "@shepherdjerred/finance/engine/flows.ts";
import {
  centsToDollars,
  formatFullDate,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { FinancePrismaClient } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import type { CategoryMover } from "@shepherdjerred/finance/server/types.ts";

const ACCOUNT_KINDS: Readonly<Record<PrismaAccountType, AccountKind>> = {
  checking: "bank",
  savings: "bank",
  cash: "bank",
  credit_card: "card",
  loan: "loan",
  investment: "investment",
  retirement: "retirement",
  real_estate: "other",
  vehicle: "other",
  other: "other",
};

export function accountKind(type: PrismaAccountType): AccountKind {
  return ACCOUNT_KINDS[type];
}

export type LedgerFlow = {
  readonly id: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: bigint;
  readonly categoryId: string | null;
  readonly categoryName: string;
  readonly merchantName: string;
  readonly flow: FlowType;
};

/**
 * Every row that counts: split children instead of their parent, and nothing
 * from an excluded account.
 */
export async function loadLedgerFlows(
  prisma: FinancePrismaClient,
  range?: { readonly start: Date; readonly end: Date },
): Promise<readonly LedgerFlow[]> {
  const rows = await prisma.transaction.findMany({
    where: {
      isHidden: false,
      isSplitParent: false,
      account: { status: { not: "excluded" } },
      ...(range === undefined
        ? {}
        : { date: { gte: range.start, lte: range.end } }),
    },
    include: { account: true, category: true },
  });
  return rows.map((row) => {
    if (row.account === null || row.account === undefined) {
      throw new Error(`Transaction ${row.id} has no account`);
    }
    return {
      id: row.id,
      accountId: row.accountId,
      accountName: row.account.name,
      date: formatFullDate(row.date),
      amountCents: row.amountCents,
      categoryId: row.categoryId,
      categoryName: row.category?.name ?? "Uncategorized",
      merchantName: row.merchantName,
      flow: classifyFlow({
        amountCents: row.amountCents,
        categoryName: row.category?.name ?? null,
        categoryType: row.category?.type ?? null,
        merchantName: row.merchantName,
        isTransfer: row.isTransfer,
        accountKind: accountKind(row.account.type),
        flowOverride: row.flowOverride,
      }),
    };
  });
}

export function groupByMonth(
  flows: readonly LedgerFlow[],
): ReadonlyMap<string, readonly LedgerFlow[]> {
  const byMonth = new Map<string, LedgerFlow[]>();
  for (const flow of flows) {
    const month = flow.date.slice(0, 7);
    const rows = byMonth.get(month);
    if (rows === undefined) byMonth.set(month, [flow]);
    else rows.push(flow);
  }
  return byMonth;
}

export function spendingRows(
  flows: readonly LedgerFlow[],
): readonly CashFlowTransaction[] {
  return flows
    .filter((flow) => flow.flow === "spending")
    .map((flow) => ({
      date: flow.date,
      amountCents: flow.amountCents,
      categoryId: flow.categoryId,
      categoryName: flow.categoryName,
      categoryType: "expense",
      groupName: "Expenses",
      merchantName: flow.merchantName,
    }));
}

/** Months in a period, first to last. */
export function monthsInRange(first: string, last: string): readonly string[] {
  const months: string[] = [];
  for (let month = first; month <= last; month = shiftYearMonth(month, 1)) {
    months.push(month);
  }
  return months;
}

/**
 * Largest spending categories in a period beside what the six months before it
 * would predict for a period this long.
 */
export function categoryMovers(
  spending: readonly CashFlowTransaction[],
  period: { readonly first: string; readonly last: string },
  limit = 8,
): readonly CategoryMover[] {
  const months = new Set(monthsInRange(period.first, period.last));
  const actual = new Map<string, bigint>();
  for (const row of spending) {
    if (!months.has(row.date.slice(0, 7))) continue;
    actual.set(
      row.categoryName,
      (actual.get(row.categoryName) ?? 0n) - row.amountCents,
    );
  }
  const average = new Map<string, bigint>();
  for (const line of computeCategoryTrailingAverages(spending, period.first)) {
    average.set(
      line.categoryName,
      (average.get(line.categoryName) ?? 0n) + line.avg6mCents,
    );
  }
  return [...actual]
    .filter(([, cents]) => cents > 0n)
    .toSorted((a, b) => (b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0))
    .slice(0, limit)
    .map(([name, cents]) => ({
      name,
      actual: centsToDollars(cents),
      avg: centsToDollars((average.get(name) ?? 0n) * BigInt(months.size)),
    }));
}
