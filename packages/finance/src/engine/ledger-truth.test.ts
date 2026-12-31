import {
  array,
  assert,
  bigInt,
  boolean,
  constantFrom,
  integer,
  property,
  record,
} from "fast-check";
import { describe, expect, test } from "vitest";
import { classifyFlow, categoryTypeForName, totalFlows } from "./flows.ts";
import type { FlowTransaction } from "./flows.ts";
import { netWorthSeries } from "./net-worth.ts";
import type { NetWorthAccount } from "./net-worth.ts";

function account(
  id: string,
  over: Partial<NetWorthAccount> = {},
): NetWorthAccount {
  return {
    id,
    status: "active",
    isAsset: true,
    currentBalanceCents: 0n,
    ...over,
  };
}

function summarizeFlows(rows: readonly FlowTransaction[]) {
  return totalFlows(
    rows.map((row) => ({
      flow: classifyFlow(row),
      amountCents: row.amountCents,
    })),
  );
}

function flow(over: Partial<FlowTransaction>): FlowTransaction {
  return {
    amountCents: -1000n,
    categoryName: "Groceries",
    categoryType: "expense",
    merchantName: "Example Market",
    isTransfer: false,
    accountKind: "bank",
    ...over,
  };
}

describe("netWorthSeries", () => {
  test("carries active balances forward and drops closed accounts after their last month", () => {
    const series = netWorthSeries({
      currentMonth: "2030-04",
      accounts: [
        account("bank", { currentBalanceCents: 500n }),
        account("old-loan", { status: "closed", isAsset: false }),
      ],
      snapshots: [
        { accountId: "bank", date: "2030-01-10", balanceCents: 100n },
        { accountId: "bank", date: "2030-01-31", balanceCents: 200n },
        { accountId: "old-loan", date: "2030-02-15", balanceCents: -50n },
      ],
    });
    expect(series.map((p) => [p.month, p.netWorthCents])).toEqual([
      ["2030-01", 200n],
      ["2030-02", 150n],
      ["2030-03", 200n],
      ["2030-04", 500n],
    ]);
    expect(series[1]).toMatchObject({ assetsCents: 200n, debtCents: 50n });
  });

  test("property: the last point is the active accounts' total, and excluded accounts never matter", () => {
    const cents = bigInt({ min: -10_000_000n, max: 10_000_000n });
    const accountArb = record({
      status: constantFrom("active", "closed", "excluded"),
      isAsset: boolean(),
      currentBalanceCents: cents,
      snapshots: array(
        record({
          month: integer({ min: 1, max: 12 }),
          day: integer({ min: 1, max: 28 }),
          balanceCents: cents,
        }),
        { maxLength: 6 },
      ),
    });
    assert(
      property(array(accountArb, { maxLength: 8 }), (generated) => {
        const accounts = generated.map((a, i) => ({
          ...a,
          id: `a${String(i)}`,
        }));
        const snapshots = accounts.flatMap((a) =>
          a.snapshots.map((s) => ({
            accountId: a.id,
            date: `2030-${String(s.month).padStart(2, "0")}-${String(s.day).padStart(2, "0")}`,
            balanceCents: s.balanceCents,
          })),
        );
        const input = { accounts, snapshots, currentMonth: "2030-12" };
        const series = netWorthSeries(input);
        let expected = 0n;
        for (const a of accounts) {
          if (a.status !== "active") continue;
          expected += a.currentBalanceCents;
        }
        expect(series.at(-1)?.netWorthCents).toBe(expected);
        expect(
          netWorthSeries({
            ...input,
            accounts: accounts.filter((a) => a.status !== "excluded"),
          }),
        ).toEqual(series);
      }),
    );
  });
});

describe("flows", () => {
  test.each([
    [{ categoryName: "Loan Repayment" }, "debt_payment"],
    [{ categoryName: "Buy" }, "investment"],
    [{ categoryName: "Buy", accountKind: "retirement" }, "transfer"],
    [
      { categoryName: "Sell", categoryType: "income", amountCents: 500n },
      "income",
    ],
    [
      { categoryName: "Loan Repayment", accountKind: "loan", amountCents: 1n },
      "transfer",
    ],
    [{ categoryName: "Uncategorized", amountCents: 1n }, "income"],
    [{ categoryName: null, accountKind: "loan" }, "transfer"],
    [{ categoryName: null, accountKind: "investment" }, "transfer"],
    [{ categoryName: null, accountKind: "card", amountCents: 1n }, "spending"],
    [
      {
        categoryName: null,
        accountKind: "card",
        amountCents: 1n,
        merchantName: "Payment",
      },
      "transfer",
    ],
    [{ isTransfer: true }, "transfer"],
    [
      {
        amountCents: 5000n,
        categoryName: "Interest",
        categoryType: "income",
        merchantName: "Example Inc Class A",
      },
      "equity_sale",
    ],
    [
      {
        amountCents: 2500n,
        categoryName: "Dividends & Capital Gains",
        categoryType: "income",
        merchantName: "Example Inc Class A",
      },
      "income",
    ],
    [{ amountCents: 2500n, merchantName: "Example Yoga Class A" }, "spending"],
    [
      {
        amountCents: 2500n,
        categoryName: null,
        accountKind: "card",
        merchantName: "Example Yoga Class A",
      },
      "spending",
    ],
    [
      { amountCents: 5n, categoryName: "Interest", categoryType: "income" },
      "income",
    ],
    [{ categoryName: null, categoryType: null }, "spending"],
    [{ flowOverride: "transfer" }, "transfer"],
  ] as const)("classifies %o as %s", (over, expected) => {
    expect(classifyFlow(flow(over))).toBe(expected);
  });

  test("keeps debt, investments and equity out of spending and ordinary income", () => {
    const pay = { categoryName: "Paychecks", categoryType: "income" } as const;
    expect(
      summarizeFlows([
        flow({ ...pay, amountCents: 10_000n }),
        flow({
          categoryName: "Sell",
          accountKind: "investment",
          categoryType: "income",
          amountCents: 30_000n,
        }),
        flow({ amountCents: -4500n }),
        flow({ amountCents: 500n }),
        flow({ categoryName: "Auto Payment", amountCents: -2000n }),
        flow({ categoryName: "Buy", amountCents: -1000n }),
        flow({ isTransfer: true, amountCents: -9999n }),
      ]),
    ).toEqual({
      incomeCents: 10_000n,
      equitySaleCents: 30_000n,
      spendingCents: 4000n,
      debtPaymentCents: 2000n,
      investmentCents: 1000n,
      savedCents: 6000n,
      savedWithEquityCents: 36_000n,
      savingsRateBps: 6000,
      savingsRateWithEquityBps: 9000,
    });
  });

  test("reports no savings rate without income, and types categories by name", () => {
    expect(summarizeFlows([flow({})]).savingsRateBps).toBeNull();
    expect(categoryTypeForName("Travel & Vacation")).toBe("expense");
    expect(categoryTypeForName("Credit Card Payment")).toBe("transfer");
    expect(categoryTypeForName(" paychecks ")).toBe("income");
  });
});
