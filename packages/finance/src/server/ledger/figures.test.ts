import type {
  AccountStatus,
  AccountType,
  FlowType,
} from "#generated/prisma/client.ts";
import { categoryTypeForName } from "@shepherdjerred/finance/engine/flows.ts";
import { describe, expect, it } from "vitest";
import { createFakeFinancePrisma } from "@shepherdjerred/finance/server/testing/fake-prisma.ts";
import { PrismaFinanceStore } from "@shepherdjerred/finance/server/prisma-store.ts";

const NOW = new Date("2030-04-20T20:00:00.000Z");

function ledger(now = NOW) {
  const fake = createFakeFinancePrisma();
  const store = new PrismaFinanceStore(fake.prisma, { clock: () => now });
  let rows = 0;

  async function category(name: string): Promise<string> {
    const type = categoryTypeForName(name);
    const group = await fake.prisma.categoryGroup.upsert({
      where: { name: type },
      update: {},
      create: { name: type, type },
    });
    const row = await fake.prisma.category.upsert({
      where: { name },
      update: {},
      create: { name, groupId: group.id, type },
    });
    return row.id;
  }

  return {
    store,
    category,
    async account(
      name: string,
      type: AccountType,
      balanceCents: bigint,
      status: AccountStatus = "active",
    ): Promise<string> {
      const row = await fake.prisma.account.create({
        data: {
          name,
          type,
          isAsset: type !== "loan" && type !== "credit_card",
          balanceCents,
          status,
        },
      });
      return row.id;
    },
    async balance(accountId: string, date: string, balanceCents: bigint) {
      const asOfDate = new Date(`${date}T00:00:00.000Z`);
      await fake.prisma.balanceSnapshot.upsert({
        where: { accountId_asOfDate: { accountId, asOfDate } },
        update: { balanceCents, source: "test" },
        create: { accountId, asOfDate, balanceCents, source: "test" },
      });
    },
    async tx(input: {
      readonly accountId: string;
      readonly date: string;
      readonly amountCents: bigint;
      readonly category?: string;
      readonly merchant?: string;
      readonly isTransfer?: boolean;
      readonly isSplitParent?: boolean;
      readonly parentTransactionId?: string;
      readonly flowOverride?: FlowType;
    }): Promise<string> {
      rows += 1;
      const row = await fake.prisma.transaction.create({
        data: {
          accountId: input.accountId,
          categoryId:
            input.category === undefined
              ? null
              : await category(input.category),
          date: new Date(`${input.date}T00:00:00.000Z`),
          amountCents: input.amountCents,
          merchantName: input.merchant ?? "Example Shop",
          isTransfer: input.isTransfer ?? false,
          isSplitParent: input.isSplitParent ?? false,
          parentTransactionId: input.parentTransactionId ?? null,
          flowOverride: input.flowOverride ?? null,
          dedupHash: `row-${String(rows)}`,
        },
      });
      return row.id;
    },
  };
}

function sum(nodes: readonly { readonly val: number }[]): number {
  return nodes.reduce((total, node) => total + node.val, 0);
}

describe("net worth figures", () => {
  it("shows one number in the headline, the account list and the chart", async () => {
    const l = ledger();
    const bank = await l.account("Bank", "checking", 100_000n);
    const card = await l.account("Card", "credit_card", 20_000n); // owed, reported positive
    const oldLoan = await l.account("Old loan", "loan", -5_000_000n, "closed");
    const notMine = await l.account(
      "Not mine",
      "checking",
      700_000n,
      "excluded",
    );
    for (const date of ["2030-03-31", "2030-04-19"]) {
      await l.balance(bank, date, 90_000n);
      await l.balance(card, date, 20_000n);
      await l.balance(oldLoan, date, -5_000_000n);
      await l.balance(notMine, date, 700_000n);
    }

    const overview = await l.store.getOverview();
    const accounts = await l.store.listAccounts();
    expect(overview.netWorth).toBe(800);
    expect(accounts.totalNetWorth).toBe(800);
    expect(overview.months.at(-1)).toMatchObject({
      id: "2030-04",
      nw: 800,
      assets: 1000,
      debt: 200,
    });
    expect(overview.totalAccounts).toBe(2);
    // The closed loan still counts in the month it reported.
    expect(overview.months.at(-2)?.nw).toBe(-49_300);
  });

  it("keeps the Pacific month after UTC has moved on", async () => {
    const l = ledger(new Date("2031-01-01T02:00:00.000Z"));
    await l.account("Bank", "checking", 100n);
    const overview = await l.store.getOverview();
    expect(overview.asOfDate).toBe("Dec 31, 2030");
    expect(overview.months.at(-1)?.id).toBe("2030-12");
  });
});

describe("cash flow figures", () => {
  it("separates pay, share sales, spending, debt and transfers", async () => {
    const l = ledger();
    const bank = await l.account("Bank", "checking", 0n);
    const loan = await l.account("Loan", "loan", 0n);
    const retirement = await l.account("Retirement", "retirement", 0n);
    const ex = await l.account("Not mine", "checking", 0n, "excluded");
    const date = "2030-04-10";
    await l.tx({
      accountId: bank,
      date,
      amountCents: 500_000n,
      category: "Paychecks",
    });
    await l.tx({
      accountId: bank,
      date,
      amountCents: 1_000_000n,
      category: "Interest",
      merchant: "Example Inc Class A",
    });
    await l.tx({
      accountId: bank,
      date,
      amountCents: -200_000n,
      category: "Rent",
    });
    await l.tx({
      accountId: bank,
      date,
      amountCents: 50_000n,
      category: "Rent",
      merchant: "Refund",
    });
    await l.tx({
      accountId: bank,
      date,
      amountCents: -100_000n,
      category: "Loan Repayment",
    });
    await l.tx({
      accountId: loan,
      date,
      amountCents: 100_000n,
      category: "Loan Repayment",
    });
    await l.tx({
      accountId: retirement,
      date,
      amountCents: -90_000n,
      category: "Buy",
    });
    await l.tx({
      accountId: bank,
      date,
      amountCents: -70_000n,
      category: "Transfer",
      isTransfer: true,
    });
    await l.tx({
      accountId: ex,
      date,
      amountCents: -30_000n,
      category: "Groceries",
    });

    const flow = await l.store.getCashFlow("dec");
    expect(flow).toMatchObject({
      incomeTotal: 5000,
      rsuTotal: 10_000,
      expenseTotal: 1500,
      debtPaid: 1000,
      invested: 0,
      netSaved: 3500,
      rate: "70.0%",
      rateWithRsu: "90.0%",
    });
    expect(sum(flow.sources)).toBe(sum(flow.targets));

    const overview = await l.store.getOverview();
    expect(overview.months.at(-1)).toMatchObject({
      inc: 5000,
      rsu: 10_000,
      exp: 1500,
    });
    const budgets = await l.store.getBudgets();
    expect(budgets.totalSpent).toBe(1500);
  });

  it("counts split items in their own categories, not the parent's", async () => {
    const l = ledger();
    const bank = await l.account("Bank", "checking", 0n);
    const parentTransactionId = await l.tx({
      accountId: bank,
      date: "2030-04-02",
      amountCents: -3000n,
      category: "Shopping",
      isSplitParent: true,
    });
    for (const [category, amountCents] of [
      ["Groceries", -1000n],
      ["Pets", -2000n],
    ] as const) {
      await l.tx({
        accountId: bank,
        date: "2030-04-02",
        amountCents,
        category,
        parentTransactionId,
      });
    }
    const flow = await l.store.getCashFlow("dec");
    expect(flow.expenseTotal).toBe(30);
    expect(flow.cats.map((c) => [c.name, c.actual])).toEqual([
      ["Pets", 20],
      ["Groceries", 10],
    ]);
  });

  it("lets a person's choice override the category", async () => {
    const l = ledger();
    const bank = await l.account("Bank", "checking", 0n);
    await l.tx({
      accountId: bank,
      date: "2030-04-02",
      amountCents: -5000n,
      category: "Software",
      flowOverride: "transfer",
    });
    const flow = await l.store.getCashFlow("dec");
    expect(flow.expenseTotal).toBe(0);
  });

  it("compares each category with the six months before, and says nothing about a missing rate", async () => {
    const l = ledger();
    const bank = await l.account("Bank", "checking", 0n);
    for (const month of ["10", "11", "12"]) {
      await l.tx({
        accountId: bank,
        date: `2029-${month}-05`,
        amountCents: -6000n,
        category: "Groceries",
      });
    }
    await l.tx({
      accountId: bank,
      date: "2030-04-05",
      amountCents: -9000n,
      category: "Groceries",
    });
    const flow = await l.store.getCashFlow("dec");
    expect(flow.cats).toEqual([{ name: "Groceries", actual: 90, avg: 30 }]);
    expect(flow.rate).toBe("—");
  });
});

describe("budgets and recurring", () => {
  it("reports a missing budget as missing and suggests the average", async () => {
    const l = ledger();
    const bank = await l.account("Bank", "checking", 0n);
    await l.tx({
      accountId: bank,
      date: "2030-03-05",
      amountCents: -60_000n,
      category: "Groceries",
    });
    const before = await l.store.getBudgets();
    const groceries = before.categories.find((c) => c.name === "Groceries");
    expect(groceries).toMatchObject({ budget: null, suggested: 100, spent: 0 });
    if (groceries === undefined) throw new Error("Expected Groceries");
    const after = await l.store.updateBudgetTarget(groceries.id, 0);
    expect(after.category.budget).toBe(0);
  });

  it("finds subscriptions, their price rises, and ignores ended ones", async () => {
    const l = ledger();
    const card = await l.account("Card", "credit_card", 0n);
    const charge = (month: string, merchant: string, amountCents: bigint) =>
      l.tx({
        accountId: card,
        date: `2030-${month}-15`,
        amountCents,
        category: "Software",
        merchant,
      });
    for (const month of ["01", "02", "03"]) {
      await charge(month, "Example Stream", -1000n);
    }
    await charge("04", "Example Stream", -1500n);
    for (const month of ["01", "02"]) await charge(month, "Old App", -500n);
    await l.tx({
      accountId: card,
      date: "2029-12-15",
      amountCents: -500n,
      category: "Software",
      merchant: "Old App",
    });

    const recurring = await l.store.listRecurring();
    expect(recurring.subscriptions).toHaveLength(1);
    expect(recurring.subscriptions[0]).toMatchObject({
      name: "Example Stream",
      account: "Card",
      monthly: 15,
      prev: 10,
      hike: "$10.00 → $15.00",
    });
    expect(recurring.upcoming[0]?.due).toBe("May 15");
  });
});
