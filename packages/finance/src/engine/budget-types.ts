/**
 * Internal helpers for the Flex Budget and monthly rollover engine.
 * Pure TypeScript — zero DB, DOM, or React dependencies.
 */

import { type Cents, ratioBps } from "./money.ts";

export type CategoryType = "income" | "expense" | "transfer";
export type FlexBucket = "fixed" | "non_monthly" | "flexible";

export type BudgetCategoryDef = {
  readonly id: string;
  readonly name: string;
  readonly type: CategoryType;
  readonly flexBucket: FlexBucket;
  readonly isRollover: boolean;
  readonly rolloverStartMonth?: string | null;
};

export type BudgetAllocationInput = {
  readonly categoryId: string;
  readonly month: string; // YYYY-MM
  readonly plannedCents: Cents;
  readonly rolloverAdjustmentCents?: Cents;
};

export type BudgetTransactionInput = {
  readonly categoryId: string | null;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents; // positive = inflow, negative = outflow
  readonly isTransfer?: boolean;
  readonly isHidden?: boolean;
  readonly isSplitParent?: boolean;
};

export type CategoryBudgetLine = {
  readonly categoryId: string;
  readonly name: string;
  readonly type: CategoryType;
  readonly flexBucket: FlexBucket;
  readonly isRollover: boolean;
  readonly rolloverInCents: Cents;
  readonly rolloverAdjustmentCents: Cents;
  readonly plannedCents: Cents;
  readonly availableCents: Cents;
  readonly actualCents: Cents;
  readonly remainingCents: Cents;
  readonly rolloverOutCents: Cents;
  readonly percentUsedBps: number;
};

export type FlexBucketSummary = {
  readonly bucket: FlexBucket;
  readonly plannedCents: Cents;
  readonly rolloverInCents: Cents;
  readonly availableCents: Cents;
  readonly actualCents: Cents;
  readonly remainingCents: Cents;
};

export function createEmptyBucketSummary(
  bucket: FlexBucket,
): FlexBucketSummary {
  return {
    bucket,
    plannedCents: 0n,
    rolloverInCents: 0n,
    availableCents: 0n,
    actualCents: 0n,
    remainingCents: 0n,
  };
}

export function sumMonthTransactionsByCategory(
  transactions: readonly BudgetTransactionInput[],
  month: string,
): Map<string, Cents> {
  const sums = new Map<string, Cents>();
  for (const tx of transactions) {
    if (
      tx.isTransfer === true ||
      tx.isHidden === true ||
      tx.isSplitParent === true ||
      tx.categoryId === null ||
      !tx.date.startsWith(month)
    ) {
      continue;
    }
    sums.set(tx.categoryId, (sums.get(tx.categoryId) ?? 0n) + tx.amountCents);
  }
  return sums;
}

export type ComputeCategoryLineInput = {
  readonly category: BudgetCategoryDef;
  readonly month: string;
  readonly allocation: BudgetAllocationInput | undefined;
  readonly netSigned: Cents;
  readonly priorRollovers: ReadonlyMap<string, Cents> | undefined;
};

export function computeCategoryLine(
  input: ComputeCategoryLineInput,
): CategoryBudgetLine {
  const { category, month, allocation, netSigned, priorRollovers } = input;
  const plannedCents = allocation?.plannedCents ?? 0n;

  if (category.type === "income") {
    const actualCents = netSigned;
    return {
      categoryId: category.id,
      name: category.name,
      type: category.type,
      flexBucket: category.flexBucket,
      isRollover: false,
      rolloverInCents: 0n,
      rolloverAdjustmentCents: 0n,
      plannedCents,
      availableCents: plannedCents,
      actualCents,
      remainingCents: plannedCents - actualCents,
      rolloverOutCents: 0n,
      percentUsedBps: ratioBps(actualCents, plannedCents),
    };
  }

  const rolloverAdjustmentCents = allocation?.rolloverAdjustmentCents ?? 0n;
  const rolloverActive =
    category.isRollover &&
    (category.rolloverStartMonth === undefined ||
      category.rolloverStartMonth === null ||
      month >= category.rolloverStartMonth);
  const rolloverInCents = rolloverActive
    ? (priorRollovers?.get(category.id) ?? 0n)
    : 0n;

  const actualCents = -netSigned;
  const availableCents =
    rolloverInCents + plannedCents + rolloverAdjustmentCents;
  const remainingCents = availableCents - actualCents;
  const rolloverOutCents = rolloverActive ? remainingCents : 0n;

  return {
    categoryId: category.id,
    name: category.name,
    type: category.type,
    flexBucket: category.flexBucket,
    isRollover: rolloverActive,
    rolloverInCents,
    rolloverAdjustmentCents,
    plannedCents,
    availableCents,
    actualCents,
    remainingCents,
    rolloverOutCents,
    percentUsedBps: ratioBps(actualCents, availableCents),
  };
}

export function addLineToBucket(
  prev: FlexBucketSummary,
  line: CategoryBudgetLine,
): FlexBucketSummary {
  return {
    bucket: prev.bucket,
    plannedCents: prev.plannedCents + line.plannedCents,
    rolloverInCents: prev.rolloverInCents + line.rolloverInCents,
    availableCents: prev.availableCents + line.availableCents,
    actualCents: prev.actualCents + line.actualCents,
    remainingCents: prev.remainingCents + line.remainingCents,
  };
}
