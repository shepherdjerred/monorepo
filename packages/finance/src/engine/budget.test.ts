import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import type {
  BudgetAllocationInput,
  BudgetCategoryDef,
  BudgetTransactionInput,
} from "./budget-types.ts";
import { computeMonthlyBudget, computeMultiMonthBudgets } from "./budget.ts";

describe("budget engine", () => {
  const categories: readonly BudgetCategoryDef[] = [
    {
      id: "cat-income",
      name: "Paycheck",
      type: "income",
      flexBucket: "fixed",
      isRollover: false,
    },
    {
      id: "cat-rent",
      name: "Rent",
      type: "expense",
      flexBucket: "fixed",
      isRollover: false,
    },
    {
      id: "cat-auto-maint",
      name: "Auto Maintenance",
      type: "expense",
      flexBucket: "non_monthly",
      isRollover: true,
    },
    {
      id: "cat-dining",
      name: "Dining",
      type: "expense",
      flexBucket: "flexible",
      isRollover: false,
    },
  ];

  test("computes Flex Budget buckets and mid-month pace indicator", () => {
    const result = computeMonthlyBudget({
      month: "2026-04",
      categories,
      allocations: [
        { categoryId: "cat-income", month: "2026-04", plannedCents: 800_000n },
        { categoryId: "cat-rent", month: "2026-04", plannedCents: 250_000n },
        {
          categoryId: "cat-auto-maint",
          month: "2026-04",
          plannedCents: 20_000n,
        },
        { categoryId: "cat-dining", month: "2026-04", plannedCents: 60_000n },
      ],
      transactions: [
        { categoryId: "cat-income", date: "2026-04-01", amountCents: 800_000n },
        { categoryId: "cat-rent", date: "2026-04-01", amountCents: -250_000n },
        { categoryId: "cat-dining", date: "2026-04-10", amountCents: -30_000n },
        // Transfer should be ignored
        {
          categoryId: "cat-dining",
          date: "2026-04-12",
          amountCents: -99_900n,
          isTransfer: true,
        },
      ],
      priorRollovers: new Map([["cat-auto-maint", 15_000n]]),
      asOfDate: "2026-04-15",
    });

    expect(result.incomeActualCents).toBe(800_000n);
    expect(result.buckets.fixed.plannedCents).toBe(250_000n);
    expect(result.buckets.fixed.actualCents).toBe(250_000n);
    expect(result.buckets.non_monthly.rolloverInCents).toBe(15_000n);
    expect(result.buckets.non_monthly.availableCents).toBe(35_000n);
    expect(result.buckets.flexible.remainingCents).toBe(30_000n);
    expect(result.expenseAvailableCents).toBe(345_000n);
    expect(result.expenseActualCents).toBe(280_000n);
    expect(result.pace.elapsedDays).toBe(15);
    expect(result.pace.totalDays).toBe(30);
    expect(result.pace.status).toBe("over_pace");
  });

  test("property: multi-month rollover conserves every single cent", () => {
    const months = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"];
    const rolloverCategory: BudgetCategoryDef = {
      id: "cat-travel",
      name: "Travel",
      type: "expense",
      flexBucket: "non_monthly",
      isRollover: true,
    };

    fc.assert(
      fc.property(
        fc.bigInt({ min: -50_000n, max: 200_000n }),
        fc.array(fc.bigInt({ min: 0n, max: 100_000n }), {
          minLength: months.length,
          maxLength: months.length,
        }),
        fc.array(fc.bigInt({ min: 0n, max: 100_000n }), {
          minLength: months.length,
          maxLength: months.length,
        }),
        (initialRollover, plannedPerMonth, spentPerMonth) => {
          const allocations: BudgetAllocationInput[] = months.map(
            (month, idx) => ({
              categoryId: rolloverCategory.id,
              month,
              plannedCents: plannedPerMonth[idx] ?? 0n,
            }),
          );
          const transactions: BudgetTransactionInput[] = months.map(
            (month, idx) => ({
              categoryId: rolloverCategory.id,
              date: `${month}-15`,
              amountCents: -(spentPerMonth[idx] ?? 0n),
            }),
          );

          const budgets = computeMultiMonthBudgets({
            months,
            categories: [rolloverCategory],
            allocations,
            transactions,
            initialRollovers: new Map([[rolloverCategory.id, initialRollover]]),
          });

          let totalPlanned = 0n;
          let totalSpent = 0n;
          for (let i = 0; i < budgets.length; i += 1) {
            const line = budgets[i]?.categories[0];
            expect(line).toBeDefined();
            if (line === undefined) {
              continue;
            }
            totalPlanned += line.plannedCents;
            totalSpent += line.actualCents;

            if (i > 0) {
              const prevLine = budgets[i - 1]?.categories[0];
              expect(line.rolloverInCents).toBe(prevLine?.rolloverOutCents);
            }
          }

          const finalRolloverOut =
            budgets.at(-1)?.categories[0]?.rolloverOutCents ?? 0n;
          expect(finalRolloverOut).toBe(
            initialRollover + totalPlanned - totalSpent,
          );
        },
      ),
    );
  });
});
