import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import { dollarsToCents } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import { createTestLedger } from "@shepherdjerred/finance/server/testing/ledger.ts";
import { describe, expect, it } from "vitest";
import type { MonthDetail } from "./months.ts";

type TestLedger = ReturnType<typeof createTestLedger>;

async function month(l: TestLedger, id = "2030-04"): Promise<MonthDetail> {
  const detail = await l.store.months.get(id);
  if (detail === null) throw new Error(`Expected ${id}`);
  return detail;
}

describe("net worth figures", () => {
  it("shows one number in the month, the account list and the chart", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 100_000n);
    const card = await l.account("Card", "credit_card", -20_000n);
    const oldLoan = await l.account("Old loan", "loan", -5_000_000n, "closed");
    const notMine = await l.account(
      "Not mine",
      "checking",
      700_000n,
      "excluded",
    );
    for (const date of ["2030-03-31", "2030-04-19"]) {
      await l.balance(bank, date, 90_000n);
      await l.balance(card, date, -20_000n);
      await l.balance(oldLoan, date, -5_000_000n);
      await l.balance(notMine, date, 700_000n);
    }

    const { months } = await l.store.months.list();
    const accounts = await l.store.accounts.overview();
    expect(accounts).toMatchObject({
      netWorth: 800,
      owned: 1000,
      owed: 200,
      count: 2,
    });
    expect(accounts.uncounted.map((row) => row.name).toSorted()).toEqual([
      "Not mine",
      "Old loan",
    ]);
    expect(months.at(-1)).toEqual({
      month: "2030-04",
      netWorth: 800,
      owned: 1000,
      owed: 200,
      change: 50_100,
    });
    // The closed loan still counts in the month it reported.
    expect(months.at(-2)?.netWorth).toBe(-49_300);
    const { bridge } = await month(l);
    expect(bridge).toMatchObject({
      start: -49_300,
      end: 800,
      change: 50_100,
    });
    // Its leaving is not a gain.
    expect(bridge?.steps.find((step) => step.id === "accounts")).toMatchObject({
      amount: 50_000,
    });
  });

  it("keeps the Pacific month after UTC has moved on", async () => {
    const l = createTestLedger(new Date("2031-01-01T02:00:00.000Z"));
    await l.account("Bank", "checking", 100n);
    const { today, months } = await l.store.months.list();
    expect(today).toBe("2030-12-31");
    expect(months.at(-1)?.month).toBe("2030-12");
  });

  it("offers every month with history, and says when there was no balance", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 50_000n);
    await l.tx({
      accountId: bank,
      date: "2027-11-05",
      amountCents: -2500n,
      category: "Groceries",
    });
    await l.balance(bank, "2028-02-29", 40_000n);

    const { months } = await l.store.months.list();
    expect(months).toHaveLength(30);
    expect(months[0]).toEqual({
      month: "2027-11",
      netWorth: null,
      owned: null,
      owed: null,
      change: null,
    });
    const oldest = await month(l, "2027-11");
    expect(oldest).toMatchObject({ spending: 25, bridge: null });
    // The first balance has nothing before it to compare with.
    expect(await month(l, "2028-02")).toMatchObject({
      netWorth: 400,
      change: null,
      bridge: null,
    });
    expect(await month(l, "2028-03")).toMatchObject({ change: 0 });
    expect(await l.store.months.get("2027-10")).toBeNull();
    expect(await l.store.months.get("2030-05")).toBeNull();
  });
});

describe("cash flow figures", () => {
  it("separates pay, share sales, spending, debt and transfers", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 0n);
    const loan = await l.account("Loan", "loan", 0n);
    const retirement = await l.account("Retirement", "retirement", 0n);
    const ex = await l.account("Not mine", "checking", 0n, "excluded");
    const date = "2030-04-10";
    const row = (
      accountId: string,
      amountCents: bigint,
      category: string,
      merchant = "Example Shop",
    ) => l.tx({ accountId, date, amountCents, category, merchant });
    await row(bank, 500_000n, "Paychecks");
    await row(bank, 1_000_000n, "Interest", "Example Inc Class A");
    await row(bank, -200_000n, "Rent");
    await row(bank, 50_000n, "Rent", "Refund");
    await row(bank, -100_000n, "Loan Repayment");
    await row(loan, 100_000n, "Loan Repayment");
    // Some lenders report the same payment below zero.
    await row(loan, -100_000n, "Student Loans", "Payment");
    await row(retirement, -90_000n, "Buy");
    await l.tx({
      accountId: bank,
      date,
      amountCents: -70_000n,
      category: "Transfer",
      isTransfer: true,
    });
    await row(ex, -30_000n, "Groceries");

    const detail = await month(l);
    expect(detail).toMatchObject({
      income: 5000,
      equitySale: 10_000,
      spending: 1500,
      debtPaid: 1000,
      invested: 0,
      kept: 13_500,
      addedToCash: 12_500,
      keptRateBps: 7000,
      keptRateWithEquityBps: 9000,
    });
    // Debt, investments and cash are exactly where the kept money went.
    expect(detail.debtPaid + detail.invested + detail.addedToCash).toBe(
      detail.kept,
    );
  });

  it("counts split items in their own categories, and opens the purchase", async () => {
    const l = createTestLedger();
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
    const detail = await month(l);
    expect(detail.spending).toBe(30);
    expect(detail.categories).toEqual([
      { name: "Pets", amount: 20, count: 1 },
      { name: "Groceries", amount: 10, count: 1 },
    ]);
    const pets = await l.store.months.rows({
      month: "2030-04",
      flow: "spending",
      category: "Pets",
    });
    expect(pets.rows.map((item) => item.transactionId)).toEqual([
      parentTransactionId,
    ]);
    const listed = await l.store.transactions.list({ category: "Pets" });
    expect(listed.transactions.map((item) => item.id)).toEqual([
      parentTransactionId,
    ]);
  });

  it("lets a person's choice override the category", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 0n);
    await l.tx({
      accountId: bank,
      date: "2030-04-02",
      amountCents: -5000n,
      category: "Software",
      flowOverride: "transfer",
    });
    expect(await month(l)).toMatchObject({ spending: 0 });
  });

  it("lists the transactions behind each figure, adding up to it", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 0n);
    for (const [date, amountCents] of [
      ["2030-04-01", -1010n],
      ["2030-04-30", -2099n],
      ["2030-04-15", 500n],
      ["2030-03-31", -9999n],
    ] as const) {
      await l.tx({ accountId: bank, date, amountCents, category: "Groceries" });
    }
    const detail = await month(l);
    const { rows, total } = await l.store.months.rows({
      month: "2030-04",
      flow: "spending",
      category: "Groceries",
    });
    expect(rows).toHaveLength(3);
    expect(sumCents(rows.map((row) => dollarsToCents(row.amount)))).toBe(
      -2609n,
    );
    expect(total).toBe(-26.09);
    expect(detail.categories[0]).toMatchObject({ amount: 26.09, count: 3 });
  });

  it("compares a category with six whole months, or says nothing", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 0n);
    const buy = (date: string, amountCents: bigint) =>
      l.tx({ accountId: bank, date, amountCents, category: "Groceries" });
    await buy("2029-11-05", -6000n);
    await buy("2030-04-05", -9000n);
    const groceries = {
      month: "2030-04",
      flow: "spending",
      category: "Groceries",
    } as const;
    expect(await l.store.months.rows(groceries)).toMatchObject({ usual: null });
    await buy("2029-10-05", -12_000n);
    expect(await l.store.months.rows(groceries)).toMatchObject({ usual: -30 });
    expect(await month(l)).toMatchObject({ keptRateBps: null });
  });
});

const monthly = async (
  l: TestLedger,
  accountId: string,
  merchant: string,
  amounts: Readonly<Record<string, bigint>>,
) => {
  for (const [date, amountCents] of Object.entries(amounts)) {
    await l.tx({
      accountId,
      date,
      amountCents,
      category: "Software",
      merchant,
    });
  }
};

describe("bills", () => {
  it("expects a yearly bill from the two before it", async () => {
    const l = createTestLedger();
    const card = await l.account("Card", "credit_card", 0n);
    await monthly(l, card, "Example Domain", {
      "2028-04-28": -2000n,
      "2029-04-28": -2000n,
    });
    const bills = await l.store.bills.get();
    expect(bills.due.map((bill) => [bill.merchant, bill.date])).toEqual([
      ["Example Domain", "2030-04-28"],
    ]);
  });

  it("sorts bills into paid, still to come and late, and marks a price rise", async () => {
    const l = createTestLedger();
    const card = await l.account("Card", "credit_card", 0n);
    await monthly(l, card, "Example Stream", {
      "2030-02-15": -1000n,
      "2030-03-15": -1000n,
      "2030-04-15": -1500n,
    });
    await monthly(l, card, "Example Gym", {
      "2030-01-25": -4000n,
      "2030-02-25": -4000n,
      "2030-03-25": -4000n,
    });
    await monthly(l, card, "Example Phone", {
      "2030-01-16": -3000n,
      "2030-02-16": -3000n,
      "2030-03-16": -3000n,
    });
    await monthly(l, card, "Example Power", {
      "2030-01-28": -8000n,
      "2030-02-28": -9900n,
      "2030-03-28": -7000n,
    });
    // Stopped charging months ago.
    await monthly(l, card, "Old App", {
      "2029-12-15": -500n,
      "2030-01-15": -500n,
      "2030-02-15": -500n,
    });

    const bills = await l.store.bills.get();
    expect(
      bills.due.map((bill) => [bill.merchant, bill.status, bill.date]),
    ).toEqual([
      ["Example Phone", "late", "2030-04-16"],
      ["Example Gym", "due", "2030-04-25"],
      ["Example Power", "due", "2030-04-28"],
    ]);
    expect(bills.due.map((bill) => bill.isEstimate)).toEqual([
      false,
      false,
      true,
    ]);
    expect(bills.due.every((bill) => bill.priceChange === null)).toBe(true);
    expect(bills.dueTotal).toBe(140);
    expect(bills.paid).toHaveLength(1);
    expect(bills.paid[0]).toMatchObject({
      merchant: "Example Stream",
      amount: 15,
      priceChange: { from: 10, to: 15, since: "2030-04-15" },
    });
    expect(bills.paidTotal).toBe(15);
  });

  it("keeps one payee together, and opens the charge, not its refund", async () => {
    const l = createTestLedger();
    const card = await l.account("Card", "credit_card", 0n);
    const gym = (date: string, amountCents: bigint, merchant = "Example Gym") =>
      l.tx({
        accountId: card,
        date,
        amountCents,
        category: "Fitness",
        merchant,
      });
    await gym("2030-03-22", -1000n);
    await gym("2030-03-29", -1000n);
    const spaced = await gym("2030-04-05", -1000n, "Example  Gym");
    const charge = await gym("2030-04-12", -1000n);
    await gym("2030-04-12", 500n);

    const { paid } = await l.store.bills.get();
    expect(paid.map((bill) => [bill.transactionId, bill.amount])).toEqual([
      [charge, 10],
      [spaced, 10],
    ]);
  });

  it("leaves out a shop visited every week", async () => {
    const l = createTestLedger();
    const card = await l.account("Card", "credit_card", 0n);
    await monthly(l, card, "Example Cafe", {
      "2030-03-23": -650n,
      "2030-03-30": -1210n,
      "2030-04-06": -480n,
      "2030-04-13": -1500n,
    });
    const bills = await l.store.bills.get();
    expect([...bills.due, ...bills.paid, ...bills.later]).toEqual([]);
  });
});

describe("accounts", () => {
  it("says where each balance came from, and keeps excluded ones out of totals", async () => {
    const l = createTestLedger();
    await l.account("Never read", "savings", 0n);
    const car = await l.account("Car", "vehicle", 1_500_000n);
    await l.balance(car, "2030-02-10", 1_500_000n, "manual");
    const old = await l.account("Old import", "cash", 5000n);
    await l.balance(old, "2030-01-31", 5000n, "monarch");
    const wallet = await l.account("Wallet card", "credit_card", -7000n);
    await l.balance(wallet, "2030-04-19", -7000n, "estimated");

    const overview = await l.store.accounts.overview();
    const views = new Map(
      overview.groups
        .flatMap((group) => group.accounts)
        .map((view) => [view.name, view]),
    );
    expect(views.get("Never read")).toMatchObject({
      origin: "unknown",
      asOf: null,
    });
    expect(views.get("Car")).toMatchObject({
      origin: "entered",
      asOf: "2030-02-10",
      isOld: false,
    });
    expect(views.get("Old import")).toMatchObject({
      origin: "imported",
      isOld: true,
    });
    expect(views.get("Wallet card")).toMatchObject({ origin: "estimated" });
    expect(overview.groups.map((group) => [group.id, group.total])).toEqual([
      ["cash", 50],
      ["cards", -70],
      ["property", 15_000],
    ]);
    const detail = await l.store.accounts.get(car);
    expect(detail?.history.map((point) => point.balance)).toEqual([
      15_000, 15_000, 15_000,
    ]);
  });
});
