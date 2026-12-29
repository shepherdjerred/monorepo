import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import type { CashFlowTransaction } from "./cashflow-sankey.ts";
import {
  buildCashFlowSankey,
  computeCashFlowSummary,
  computeCategoryTrailingAverages,
  computeTopMerchants,
} from "./cashflow.ts";
import { sumCents } from "./money.ts";

describe("cashflow engine", () => {
  test("computes summary, trailing averages, and top merchants", () => {
    const txs: CashFlowTransaction[] = [
      {
        date: "2026-04-01",
        amountCents: 1_000_000n,
        categoryId: "inc-1",
        categoryName: "Salary",
        categoryType: "income",
        groupName: "Income",
        merchantName: "Employer",
      },
      {
        date: "2026-04-05",
        amountCents: -40_000n,
        categoryId: "exp-groc",
        categoryName: "Groceries",
        categoryType: "expense",
        groupName: "Food",
        merchantName: "Costco",
      },
      {
        date: "2026-04-12",
        amountCents: -20_000n,
        categoryId: "exp-groc",
        categoryName: "Groceries",
        categoryType: "expense",
        groupName: "Food",
        merchantName: "Costco",
      },
      {
        date: "2026-03-10",
        amountCents: -30_000n,
        categoryId: "exp-groc",
        categoryName: "Groceries",
        categoryType: "expense",
        groupName: "Food",
        merchantName: "Trader Joe's",
      },
      {
        date: "2026-02-10",
        amountCents: -30_000n,
        categoryId: "exp-groc",
        categoryName: "Groceries",
        categoryType: "expense",
        groupName: "Food",
        merchantName: "Trader Joe's",
      },
      {
        date: "2026-01-10",
        amountCents: -30_000n,
        categoryId: "exp-groc",
        categoryName: "Groceries",
        categoryType: "expense",
        groupName: "Food",
        merchantName: "Trader Joe's",
      },
    ];

    const aprilTxs = txs.filter((t) => t.date.startsWith("2026-04"));
    const summary = computeCashFlowSummary(aprilTxs);
    expect(summary.totalIncomeCents).toBe(1_000_000n);
    expect(summary.totalExpenseCents).toBe(60_000n);
    expect(summary.netSavingsCents).toBe(940_000n);
    expect(summary.savingsRateBps).toBe(9400);

    const trailing = computeCategoryTrailingAverages(txs, "2026-04");
    expect(trailing).toHaveLength(1);
    expect(trailing[0]?.currentMonthCents).toBe(60_000n);
    expect(trailing[0]?.avg3mCents).toBe(30_000n);
    expect(trailing[0]?.deltaVs3mCents).toBe(30_000n);

    const topMerchants = computeTopMerchants(txs, 2);
    expect(topMerchants[0]?.merchantName).toBe("Trader Joe's");
    expect(topMerchants[0]?.totalSpentCents).toBe(90_000n);
    expect(topMerchants[1]?.merchantName).toBe("Costco");
    expect(topMerchants[1]?.totalSpentCents).toBe(60_000n);
  });

  test("property: Sankey strictly conserves totalInflow === totalOutflow + netSavings and hub flow", () => {
    const incomeTxArb = fc.record({
      date: fc.constant("2026-04-15"),
      amountCents: fc.bigInt({ min: 1n, max: 2_000_000n }),
      categoryId: fc.constantFrom("inc-salary", "inc-bonus", "inc-div"),
      categoryName: fc.constantFrom("Salary", "Bonus", "Dividends"),
      categoryType: fc.constant<"income">("income"),
      groupName: fc.constant("Income"),
      merchantName: fc.constant("Employer"),
    });

    const expenseTxArb = fc.record({
      date: fc.constant("2026-04-15"),
      amountCents: fc.bigInt({ min: -500_000n, max: -1n }),
      categoryId: fc.constantFrom(
        "exp-rent",
        "exp-groc",
        "exp-dining",
        "exp-auto",
      ),
      categoryName: fc.constantFrom("Rent", "Groceries", "Dining", "Auto"),
      categoryType: fc.constant<"expense">("expense"),
      groupName: fc.constantFrom("Housing", "Food", "Transport"),
      merchantName: fc.constant("Vendor"),
    });

    const transferTxArb = fc.record({
      date: fc.constant("2026-04-15"),
      amountCents: fc.bigInt({ min: -500_000n, max: 500_000n }),
      categoryId: fc.constant("xfer-cc"),
      categoryName: fc.constant("Credit Card Payment"),
      categoryType: fc.constant<"transfer">("transfer"),
      groupName: fc.constant("Transfers"),
      merchantName: fc.constant("Chase"),
      isTransfer: fc.constant(true),
    });

    fc.assert(
      fc.property(
        fc.array(fc.oneof(incomeTxArb, expenseTxArb, transferTxArb), {
          maxLength: 30,
        }),
        (transactions) => {
          const sankey = buildCashFlowSankey(transactions);

          // Core conservation law
          expect(sankey.totalInflowCents).toBe(
            sankey.totalOutflowCents + sankey.netSavingsCents,
          );

          // Hub flow conservation: sum(links into hub) === sum(links out of hub)
          const hubIn = sumCents(
            sankey.links
              .filter((l) => l.target === "hub:total_income")
              .map((l) => l.amountCents),
          );
          const hubOut = sumCents(
            sankey.links
              .filter((l) => l.source === "hub:total_income")
              .map((l) => l.amountCents),
          );
          expect(hubIn).toBe(hubOut);

          // Every expense_group node conserves incoming === outgoing
          for (const node of sankey.nodes) {
            if (node.kind === "expense_group") {
              const groupIn = sumCents(
                sankey.links
                  .filter((l) => l.target === node.id)
                  .map((l) => l.amountCents),
              );
              const groupOut = sumCents(
                sankey.links
                  .filter((l) => l.source === node.id)
                  .map((l) => l.amountCents),
              );
              expect(groupIn).toBe(groupOut);
              expect(groupIn).toBe(node.amountCents);
            }
          }
        },
      ),
    );
  });
});
