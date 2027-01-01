import { describe, expect, it } from "vitest";
import { createTestLedger } from "@shepherdjerred/finance/server/testing/ledger.ts";
import { SimpleFinAdapter } from "@shepherdjerred/finance/connectors/adapters/simplefin.ts";

const instrument = {
  symbol: "INDEX",
  shares: "2.5",
  market_value: "125.00",
  cost_basis: "95.00",
  currency: "USD",
};
function result(date: string, holdings: unknown[] | undefined) {
  return new SimpleFinAdapter({
    accessUrl: "https://user:sample@example.com/simplefin",
    fetch: () =>
      Promise.resolve(
        Response.json({
          accounts: [
            {
              id: "test",
              org: { name: "Example Financial" },
              balance: "250.00",
              "balance-date": Date.parse(date + "T20:00:00.000Z") / 1000,
              name: "Example brokerage",
              currency: "USD",
              holdings,
            },
          ],
        }),
      ),
  }).syncAccountsAndTransactions();
}

describe("Investment reporting", () => {
  it("captures a whole dated snapshot, coalesces lots and replaces sold positions on replay", async () => {
    const ledger = createTestLedger();
    await ledger.account("Example brokerage", "investment", 0n);
    await ledger.account("Superseded", "retirement", 3400n, "excluded");
    const sync = async (day: string, data: unknown[] | undefined) => {
      await ledger.store.ingestConnectorSyncResult(
        "simplefin",
        await result(day, data),
      );
      return ledger.store.investments.get();
    };
    const report = await sync("2030-04-18", [instrument, instrument]);
    expect(report.accounts).toHaveLength(1);
    expect(report.accounts[0]).toMatchObject({
      asOf: "2030-04-18",
      balance: 250,
      positions: [
        { ticker: "INDEX", shares: 5, value: 250, price: 50, basis: 190 },
      ],
    });
    const old = await sync("2030-04-17", []);
    expect(old.accounts[0]?.positions).toHaveLength(1);
    const missing = await sync("2030-04-19", undefined);
    expect(missing.accounts[0]?.positions).toHaveLength(1);
    const malformed = await sync("2030-04-19", [
      instrument,
      { shares: "unknown" },
    ]);
    expect(malformed.accounts[0]?.positions[0]?.shares).toBe(5);
    const partial = await sync("2030-04-19", [
      instrument,
      { ...instrument, cost_basis: null },
    ]);
    expect(partial.accounts[0]?.positions[0]?.basis).toBeNull();
    const sold = await sync("2030-04-19", []);
    expect(sold.accounts[0]?.positions).toEqual([]);
  });
  it("deduplicates a contribution purchase, keeps later buy-only contributions and excludes trades", async () => {
    const l = createTestLedger();
    const accountId = await l.account("Workplace", "retirement", 165_000n);
    await l.balance(accountId, "2030-02-28", 100_000n);
    await l.balance(accountId, "2030-03-10", 120_000n);
    await l.balance(accountId, "2030-03-31", 132_000n);
    await l.balance(accountId, "2030-04-20", 165_000n);
    for (const [category, amountCents] of [
      ["Transfer", 20_000n],
      ["Buy", -20_000n],
    ] as const) {
      await l.tx({
        accountId,
        date: "2030-03-10",
        category,
        amountCents,
        merchant: "Employee contribution",
      });
    }
    await l.tx({
      accountId,
      date: "2030-03-14",
      category: "Buy",
      amountCents: -25_000n,
    });
    await l.tx({
      accountId,
      date: "2030-04-10",
      category: "Buy",
      amountCents: -10_000n,
      merchant: "Employer contribution",
    });
    await l.tx({
      accountId,
      date: "2030-04-10",
      category: "Transfer",
      amountCents: 20_000n,
      merchant: "Rollover",
    });
    const report = await l.store.investments.get();
    const points = report.accounts[0]?.points;
    expect(points?.[1]).toMatchObject({
      growth: 120,
      estimated: false,
      cash: { employee: 200, contributions: 200 },
    });
    expect(points?.[1]?.rate).toBeCloseTo(0.1);
    expect(points?.[2]).toMatchObject({
      growth: 30,
      estimated: true,
      cash: { employer: 100, contributions: 100, other: 200 },
    });
    expect(points?.[2]?.rate).toBeCloseTo(30 / 1470, 6);
  });
  it("uses the categorized split rows for investment cash flows", async () => {
    const l = createTestLedger();
    const accountId = await l.account("Plan", "retirement", 110_000n);
    await l.balance(accountId, "2030-03-31", 100_000n);
    await l.balance(accountId, "2030-04-20", 110_000n);
    const id = await l.tx({
      accountId,
      date: "2030-04-10",
      amountCents: 10_000n,
    });
    await l.prisma.transaction.update({
      where: { id },
      data: { isSplitParent: true },
    });
    for (const amountCents of [7000n, 3000n]) {
      await l.tx({
        accountId,
        date: "2030-04-10",
        category: "Investment Contribution",
        amountCents,
        parentTransactionId: id,
      });
    }
    const report = await l.store.investments.get();
    expect(report.accounts[0]?.points.at(-1)).toMatchObject({
      rate: 0,
      cash: { contributions: 100 },
    });
  });
  it("leaves gaps and periods with unknown cash movements unmeasured", async () => {
    const l = createTestLedger();
    const accountId = await l.account("Plan", "retirement", 100_000n);
    for (const day of ["2030-01-31", "2030-03-31", "2030-04-20"])
      await l.balance(accountId, day, 100_000n);
    await l.tx({
      accountId,
      date: "2030-03-03",
      category: "Transfer",
      amountCents: 1000n,
    });
    await l.tx({ accountId, date: "2030-04-01", amountCents: 900n });
    const report = await l.store.investments.get();
    const points = report.accounts[0]?.points;
    expect(points?.[1]?.value).toBeNull();
    expect(points?.map((p) => p.rate)).toEqual([null, null, null, null]);
  });
});
