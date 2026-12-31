import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import { describe, expect, it } from "vitest";
import { dollarsToCents } from "./prisma-store-mappers.ts";
import type { PrismaFinanceStore } from "./prisma-store.ts";
import { createTestLedger } from "./testing/ledger.ts";

const MONTH = "2030-04";

function add(amounts: readonly number[]): number {
  return (
    Number(sumCents(amounts.map((amount) => dollarsToCents(amount)))) / 100
  );
}

/** Net worth now, everywhere a person can read it. */
async function everyNetWorth(store: PrismaFinanceStore) {
  const [month, { months }, accounts, trends] = await Promise.all([
    store.months.get(MONTH),
    store.months.list(),
    store.accounts.overview(),
    store.trends.get(null),
  ]);
  if (month?.bridge == null) throw new Error("Expected a bridge this month");
  const { start, steps } = month.bridge;
  const rows = accounts.groups.flatMap((group) => group.accounts);
  return {
    "the month": month.netWorth,
    "the end of the bridge": month.bridge.end,
    "the start and every step": add([start, ...steps.map((s) => s.amount)]),
    "the chart's last point": months.at(-1)?.netWorth,
    "the trend's last point": trends.months.at(-1)?.netWorth,
    "the accounts total": accounts.netWorth,
    "the account groups": add(accounts.groups.map((group) => group.total)),
    "the account rows": add(rows.map((row) => row.balance)),
  };
}

const DEBTS = new Set(["card", "loan", "old"]);

/** Every kind of account, and balances with cents that are easy to lose. */
async function household() {
  const l = createTestLedger();
  const accounts = {
    bank: await l.account("Bank", "checking", 1_234_567n),
    savings: await l.account("Savings", "savings", 1_000_001n),
    card: await l.account("Card", "credit_card", -45_633n),
    broker: await l.account("Broker", "investment", 8_765_409n),
    car: await l.account("Car", "vehicle", 1_550_000n),
    loan: await l.account("Loan", "loan", -900_011n),
    old: await l.account("Old card", "credit_card", -777n, "closed"),
    other: await l.account("Not mine", "savings", 5_000_099n, "excluded"),
  };
  for (const [name, id] of Object.entries(accounts)) {
    for (const [index, date] of [
      "2030-02-28",
      "2030-03-31",
      "2030-04-12",
    ].entries()) {
      // A balance read this month is already out of date.
      const cents = BigInt(name.length * 10_007 + index * 333);
      await l.balance(id, date, DEBTS.has(name) ? -cents : cents);
    }
    await l.tx({
      accountId: id,
      date: "2030-04-10",
      amountCents: -1299n,
      category: "Groceries",
    });
  }
  return { l, accounts };
}

describe("net worth", () => {
  it("is the same number on every page", async () => {
    const { l } = await household();
    const all = await everyNetWorth(l.store);
    // 12,345.67 + 10,000.01 - 456.33 + 87,654.09 + 15,500.00 - 9,000.11
    expect(new Set(Object.values(all))).toEqual(new Set([116_043.33]));
  });

  it("drops a closed account from now on, and comes back when it counts", async () => {
    const { l, accounts } = await household();
    const before = await everyNetWorth(l.store);
    const march = await l.store.months.get("2030-03");
    await l.store.accountAdmin.setStatus({
      id: accounts.savings,
      status: "closed",
      reason: "Moved to another bank",
    });
    const closed = await everyNetWorth(l.store);
    expect(new Set(Object.values(closed))).toEqual(new Set([106_043.32]));
    expect(await l.store.months.get("2030-03")).toEqual(march);
    const april = await l.store.months.get(MONTH);
    // Losing sight of an account is not a loss.
    expect(
      april?.bridge?.steps.find((step) => step.id === "accounts")?.amount,
    ).toBeLessThan(0);
    expect(april?.spending).toBe(12.99 * 7);
    expect(await l.store.accounts.get(accounts.savings)).toMatchObject({
      status: "closed",
      statusReason: "Moved to another bank",
      mergedInto: null,
    });

    await l.store.accountAdmin.setStatus({
      id: accounts.savings,
      status: "active",
      reason: "Counted by choice",
    });
    expect(await everyNetWorth(l.store)).toEqual(before);
  });

  it("forgets a left-out account in every month, and remembers it again", async () => {
    const { l, accounts } = await household();
    const before = await Promise.all([
      everyNetWorth(l.store),
      l.store.months.list(),
      l.store.months.get("2030-03"),
      l.store.months.get(MONTH),
    ]);
    await l.store.accountAdmin.setStatus({
      id: accounts.car,
      status: "excluded",
      reason: "Not my car",
    });
    const without = await everyNetWorth(l.store);
    expect(new Set(Object.values(without))).toEqual(new Set([100_543.33]));
    const [march, april] = await Promise.all([
      l.store.months.get("2030-03"),
      l.store.months.get(MONTH),
    ]);
    expect(march?.netWorth).toBeLessThan(before[2]?.netWorth ?? 0);
    expect(april?.spending).toBeLessThan(before[3]?.spending ?? 0);

    await l.store.accountAdmin.setStatus({
      id: accounts.car,
      status: "active",
      reason: "Counted by choice",
    });
    expect(
      await Promise.all([
        everyNetWorth(l.store),
        l.store.months.list(),
        l.store.months.get("2030-03"),
        l.store.months.get(MONTH),
      ]),
    ).toEqual(before);
  });

  it("names the account a merged one lives in", async () => {
    const l = createTestLedger();
    const into = await l.account("Bank", "checking", 100n);
    const from = await l.account("Bank again", "checking", 100n);
    await l.store.accountAdmin.merge({ fromId: from, intoId: into });
    expect(await l.store.accounts.get(from)).toMatchObject({
      status: "excluded",
      mergedInto: { id: into, name: "Bank" },
    });
  });
});

describe("a month with two share sales", () => {
  it("adds only the shares that were not counted", async () => {
    const l = createTestLedger();
    const bank = await l.account("Bank", "checking", 1_000_000n);
    const broker = await l.account("Broker", "investment", 2_000_000n);
    await l.balance(bank, "2030-03-31", 0n);
    await l.balance(broker, "2030-03-31", 2_000_000n);
    // It fell for the first sale, then the market made up for it.
    await l.balance(broker, "2030-04-08", 1_400_000n);
    const sale = (date: string, amountCents: bigint) =>
      l.tx({
        accountId: bank,
        date,
        amountCents,
        category: "Interest",
        merchant: "Example Inc Class A",
      });
    await sale("2030-04-05", 600_000n);
    const fresh = await sale("2030-04-16", 400_000n);

    const month = await l.store.months.get(MONTH);
    expect(month).toMatchObject({
      equitySale: 10_000,
      bridge: { start: 20_000, end: 30_000, countedSale: 6000 },
    });
    expect(month?.bridge?.steps.map((step) => [step.id, step.amount])).toEqual([
      ["pay", 0],
      ["uncounted_sale", 4000],
      ["spending", 0],
      ["investments", 6000],
    ]);
    const { rows } = await l.store.months.rows({
      month: MONTH,
      flow: "equity_sale",
    });
    expect(month?.bridge?.uncountedSaleIds).toEqual(
      rows.filter((row) => row.transactionId === fresh).map((row) => row.id),
    );
  });
});
