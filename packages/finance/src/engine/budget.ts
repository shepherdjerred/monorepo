/**
 * Monarch Flex Budget (`fixed | non_monthly | flexible`) and monthly rollover engine.
 * Pure TypeScript — zero DB, DOM, or React dependencies.
 */

import {
  addLineToBucket,
  type BudgetAllocationInput,
  type BudgetCategoryDef,
  type BudgetTransactionInput,
  type CategoryBudgetLine,
  computeCategoryLine,
  createEmptyBucketSummary,
  type FlexBucket,
  type FlexBucketSummary,
  sumMonthTransactionsByCategory,
} from "./budget-types.ts";
import type { Cents } from "./money.ts";

export type PaceStatus = "under_pace" | "on_pace" | "over_pace";

export type PaceIndicator = {
  readonly elapsedDays: number;
  readonly totalDays: number;
  readonly expectedSpendCents: Cents;
  readonly actualSpendCents: Cents;
  readonly varianceCents: Cents;
  readonly status: PaceStatus;
};

export type MonthlyBudgetResult = {
  readonly month: string;
  readonly incomePlannedCents: Cents;
  readonly incomeActualCents: Cents;
  readonly expensePlannedCents: Cents;
  readonly expenseRolloverInCents: Cents;
  readonly expenseAvailableCents: Cents;
  readonly expenseActualCents: Cents;
  readonly expenseRemainingCents: Cents;
  readonly leftToBudgetCents: Cents;
  readonly netCashFlowCents: Cents;
  readonly buckets: Record<FlexBucket, FlexBucketSummary>;
  readonly categories: readonly CategoryBudgetLine[];
  readonly pace: PaceIndicator;
};

export type ComputeMonthlyBudgetInput = {
  readonly month: string;
  readonly categories: readonly BudgetCategoryDef[];
  readonly allocations: readonly BudgetAllocationInput[];
  readonly transactions: readonly BudgetTransactionInput[];
  readonly priorRollovers?: ReadonlyMap<string, Cents>;
  readonly asOfDate?: string;
};

export type ComputeMultiMonthBudgetsInput = {
  readonly months: readonly string[];
  readonly categories: readonly BudgetCategoryDef[];
  readonly allocations: readonly BudgetAllocationInput[];
  readonly transactions: readonly BudgetTransactionInput[];
  readonly initialRollovers?: ReadonlyMap<string, Cents>;
  readonly asOfDate?: string;
};

const MONTH_PATTERN = /^(?<year>\d{4})-(?<month>0[1-9]|1[0-2])$/;
const DATE_PATTERN =
  /^(?<year>\d{4})-(?<month>0[1-9]|1[0-2])-(?<day>0[1-9]|[12]\d|3[01])$/;

export function daysInMonth(month: string): number {
  const match = MONTH_PATTERN.exec(month);
  if (match?.groups === undefined) {
    throw new RangeError(`Invalid YYYY-MM month: "${month}"`);
  }
  const year = Number(match.groups["year"]);
  const monthNum = Number(match.groups["month"]);
  return new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
}

export function computePaceIndicator(
  month: string,
  availableExpenseCents: Cents,
  actualExpenseCents: Cents,
  asOfDate?: string,
): PaceIndicator {
  const totalDays = daysInMonth(month);
  let elapsedDays = totalDays;

  if (asOfDate !== undefined) {
    const dateMatch = DATE_PATTERN.exec(asOfDate);
    if (dateMatch?.groups !== undefined) {
      const asOfMonth = `${dateMatch.groups["year"] ?? ""}-${dateMatch.groups["month"] ?? ""}`;
      if (asOfMonth < month) {
        elapsedDays = 0;
      } else if (asOfMonth === month) {
        const day = Number(dateMatch.groups["day"]);
        elapsedDays = Math.min(Math.max(day, 1), totalDays);
      } else {
        elapsedDays = totalDays;
      }
    }
  }

  const expectedSpendCents =
    availableExpenseCents > 0n && elapsedDays > 0
      ? (availableExpenseCents * BigInt(elapsedDays)) / BigInt(totalDays)
      : 0n;
  const varianceCents = actualExpenseCents - expectedSpendCents;

  const toleranceCents =
    expectedSpendCents > 0n ? (expectedSpendCents * 5n) / 100n : 0n;
  let status: PaceStatus;
  if (varianceCents > toleranceCents) {
    status = "over_pace";
  } else if (varianceCents < -toleranceCents) {
    status = "under_pace";
  } else {
    status = "on_pace";
  }

  return {
    elapsedDays,
    totalDays,
    expectedSpendCents,
    actualSpendCents: actualExpenseCents,
    varianceCents,
    status,
  };
}

export function computeMonthlyBudget(
  input: ComputeMonthlyBudgetInput,
): MonthlyBudgetResult {
  const {
    month,
    categories,
    allocations,
    transactions,
    priorRollovers,
    asOfDate,
  } = input;

  if (!MONTH_PATTERN.test(month)) {
    throw new RangeError(`Invalid YYYY-MM month: "${month}"`);
  }

  const allocationByCategory = new Map<string, BudgetAllocationInput>();
  for (const allocation of allocations) {
    if (allocation.month === month) {
      allocationByCategory.set(allocation.categoryId, allocation);
    }
  }

  const netSignedByCategory = sumMonthTransactionsByCategory(
    transactions,
    month,
  );

  const lines: CategoryBudgetLine[] = [];
  const buckets: Record<FlexBucket, FlexBucketSummary> = {
    fixed: createEmptyBucketSummary("fixed"),
    non_monthly: createEmptyBucketSummary("non_monthly"),
    flexible: createEmptyBucketSummary("flexible"),
  };

  let incomePlannedCents = 0n;
  let incomeActualCents = 0n;
  let expensePlannedCents = 0n;
  let expenseRolloverInCents = 0n;
  let expenseAvailableCents = 0n;
  let expenseActualCents = 0n;
  let expenseRemainingCents = 0n;

  for (const category of categories) {
    if (category.type === "transfer") continue;

    const line = computeCategoryLine({
      category,
      month,
      allocation: allocationByCategory.get(category.id),
      netSigned: netSignedByCategory.get(category.id) ?? 0n,
      priorRollovers,
    });
    lines.push(line);

    if (line.type === "income") {
      incomePlannedCents += line.plannedCents;
      incomeActualCents += line.actualCents;
    } else {
      expensePlannedCents += line.plannedCents;
      expenseRolloverInCents += line.rolloverInCents;
      expenseAvailableCents += line.availableCents;
      expenseActualCents += line.actualCents;
      expenseRemainingCents += line.remainingCents;
      buckets[line.flexBucket] = addLineToBucket(
        buckets[line.flexBucket],
        line,
      );
    }
  }

  const pace = computePaceIndicator(
    month,
    expenseAvailableCents,
    expenseActualCents,
    asOfDate,
  );

  return {
    month,
    incomePlannedCents,
    incomeActualCents,
    expensePlannedCents,
    expenseRolloverInCents,
    expenseAvailableCents,
    expenseActualCents,
    expenseRemainingCents,
    leftToBudgetCents: incomePlannedCents - expensePlannedCents,
    netCashFlowCents: incomeActualCents - expenseActualCents,
    buckets,
    categories: lines,
    pace,
  };
}

export function computeMultiMonthBudgets(
  input: ComputeMultiMonthBudgetsInput,
): MonthlyBudgetResult[] {
  const {
    months,
    categories,
    allocations,
    transactions,
    initialRollovers,
    asOfDate,
  } = input;
  const results: MonthlyBudgetResult[] = [];
  let carry = new Map<string, Cents>(initialRollovers);

  for (const month of months) {
    const budget = computeMonthlyBudget({
      month,
      categories,
      allocations,
      transactions,
      priorRollovers: carry,
      ...(asOfDate === undefined ? {} : { asOfDate }),
    });
    results.push(budget);

    const nextCarry = new Map<string, Cents>();
    for (const line of budget.categories) {
      if (line.isRollover) {
        nextCarry.set(line.categoryId, line.rolloverOutCents);
      }
    }
    carry = nextCarry;
  }

  return results;
}
