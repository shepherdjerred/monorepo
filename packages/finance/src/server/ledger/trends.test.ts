import { monthsBetween } from "@shepherdjerred/finance/engine/months.ts";
import { createTestLedger } from "@shepherdjerred/finance/server/testing/ledger.ts";
import { describe, expect, it } from "vitest";

/**
 * One card from March 2028 with a hole in June 2028; the bank and a second
 * card from January 2029. The ledger's today is April 20, 2030.
 */
async function years() {
  const l = createTestLedger();
  const early = await l.account("Early", "credit_card", 0n);
  const card = await l.account("Card", "credit_card", 0n);
  const bank = await l.account("Bank", "checking", 100_000n);
  await l.balance(bank, "2029-01-31", 50_000n);
  const spend = (accountId: string, date: string, category: string) =>
    l.tx({ accountId, date, amountCents: -10_000n, category });
  for (const month of monthsBetween("2028-03", "2030-04")) {
    if (month !== "2028-06") await spend(early, `${month}-02`, "Groceries");
    if (month < "2029-01") continue;
    await spend(card, `${month}-03`, month < "2030-01" ? "Travel" : "Pets");
    await l.tx({
      accountId: bank,
      date: `${month}-01`,
      amountCents: month < "2030-01" ? 40_000n : 50_000n,
      category: "Paychecks",
    });
  }
  return l;
}

describe("trends", () => {
  it("finds where history becomes complete, and leaves holes empty", async () => {
    const l = await years();
    const trends = await l.store.trends.get(null);
    expect(trends.coverage).toEqual({
      accounts: 3,
      startedBefore: 1,
      completeFrom: "2029-01",
    });
    const months = new Map(trends.months.map((row) => [row.month, row]));
    expect(trends.months[0]?.month).toBe("2028-03");
    expect(months.get("2028-05")).toMatchObject({
      coverage: "partial",
      netWorth: null,
      figures: { spending: 100, income: 0, rateBps: null },
    });
    expect(months.get("2028-06")).toMatchObject({
      coverage: "missing",
      figures: null,
    });
    expect(months.get("2029-02")).toMatchObject({
      coverage: "complete",
      netWorth: 500,
      figures: { spending: 200, income: 400, kept: 200, rateBps: 5000 },
    });
    expect(months.get("2030-04")?.coverage).toBe("current");
    const groceries = trends.categories.find(
      ({ name }) => name === "Groceries",
    );
    expect(groceries?.byMonth.slice(0, 5)).toEqual([100, 100, 100, null, 100]);
    const travel = trends.categories.find(({ name }) => name === "Travel");
    expect(travel?.byMonth.slice(3, 5)).toEqual([null, 0]);
  });

  it("averages complete months only, within the range asked for", async () => {
    const l = await years();
    const recent = await l.store.trends.get(6);
    expect(recent.months.map(({ month }) => month)).toEqual(
      monthsBetween("2029-10", "2030-04"),
    );
    expect(recent.usual).toMatchObject({
      months: 6,
      figures: { income: 450, spending: 200, kept: 250, rateBps: 5556 },
    });
    expect(
      recent.categories.map(({ name, average }) => [name, average]),
    ).toEqual([
      ["Groceries", 100],
      ["Pets", 50],
      ["Travel", 50],
    ]);
    const all = await l.store.trends.get(null);
    expect(all.usual?.months).toBe(15);
  });

  it("compares years over the months both have in full", async () => {
    const l = await years();
    const { comparisons, years: list } = await l.store.trends.get(6);
    expect(comparisons).toHaveLength(1);
    expect(comparisons[0]).toMatchObject({
      year: "2030",
      against: "2029",
      months: ["2030-01", "2030-02", "2030-03"],
      now: { income: 1500, spending: 600 },
      before: { income: 1200, spending: 600 },
      categories: [
        { name: "Pets", now: 300, before: 0 },
        { name: "Travel", now: 0, before: 300 },
        { name: "Groceries", now: 300, before: 300 },
      ],
    });
    expect(
      list.map(({ year, months, isPartial }) => [
        year,
        months.length,
        isPartial,
      ]),
    ).toEqual([
      ["2030", 3, false],
      ["2029", 12, false],
      ["2028", 9, true],
    ]);
  });

  it("has nothing to say about an empty ledger", async () => {
    const trends = await createTestLedger().store.trends.get(12);
    expect(trends).toMatchObject({
      coverage: { completeFrom: null, accounts: 0 },
      usual: null,
      categories: [],
      years: [],
      comparisons: [],
    });
  });
});
