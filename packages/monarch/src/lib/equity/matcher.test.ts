import { describe, expect, test } from "vitest";
import { matchVestEvents, vestTotals } from "./matcher.ts";
import type { VestAward, VestEvent } from "./types.ts";
import type { MonarchTransaction } from "../monarch/types.ts";

function award(
  quantity: number,
  overrides: Partial<VestAward> = {},
): VestAward {
  return {
    awardDate: "2024-10-10",
    awardId: "900000001",
    quantity,
    fairMarketValue: 25,
    sharesWithheldForTaxes: Math.round(quantity * 0.4),
    netSharesDeposited: quantity - Math.round(quantity * 0.4),
    taxes: quantity * 25 * 0.4,
    ...overrides,
  };
}

function event(vestDate: string, awards: VestAward[]): VestEvent {
  return { vestDate, symbol: "ACME", awards };
}

function lapseRow(
  date: string,
  index = 0,
  overrides: Partial<MonarchTransaction> = {},
): MonarchTransaction {
  return {
    id: `t-${date}-${String(index)}`,
    amount: 0,
    pending: false,
    date,
    hideFromReports: false,
    plaidName: "ACME CORP CLASS A",
    notes: "",
    isRecurring: false,
    reviewStatus: "none",
    needsReview: false,
    isSplitTransaction: false,
    createdAt: date,
    updatedAt: date,
    category: { id: "c", name: "Dividends & Capital Gains" },
    merchant: { id: "m", name: "Acme Corp Class A", transactionsCount: 1 },
    account: { id: "a", displayName: "Individual ...001" },
    tags: [],
    ...overrides,
  };
}

describe("matchVestEvents", () => {
  test("claims every settlement row that follows a vest date", () => {
    const result = matchVestEvents(
      [lapseRow("2026-06-22", 0), lapseRow("2026-06-22", 1)],
      [event("2026-06-20", [award(400), award(200)])],
    );
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0]?.transactions).toHaveLength(2);
    expect(result.countMismatches).toHaveLength(0);
  });

  test("does not reach backwards: shares settle after the vest", () => {
    const result = matchVestEvents(
      [lapseRow("2026-06-19")],
      [event("2026-06-20", [award(400)])],
    );
    expect(result.matched).toHaveLength(0);
    expect(result.unmatchedEvents).toHaveLength(1);
    expect(result.unmatchedTransactions).toHaveLength(1);
  });

  test("keeps quarterly vests apart", () => {
    const result = matchVestEvents(
      [lapseRow("2026-03-23"), lapseRow("2026-06-22")],
      [event("2026-03-20", [award(200)]), event("2026-06-20", [award(400)])],
    );
    expect(result.matched).toHaveLength(2);
    expect(result.matched[0]?.transactions[0]?.date).toBe("2026-03-23");
    expect(result.matched[1]?.transactions[0]?.date).toBe("2026-06-22");
  });

  test("a row count that disagrees with the award count is surfaced", () => {
    const result = matchVestEvents(
      [lapseRow("2026-06-22")],
      [event("2026-06-20", [award(400), award(200)])],
    );
    expect(result.matched).toHaveLength(1);
    expect(result.countMismatches).toHaveLength(1);
  });

  test("ignores rows that moved cash", () => {
    const result = matchVestEvents(
      [lapseRow("2026-06-22", 0, { amount: 10_000 })],
      [event("2026-06-20", [award(400)])],
    );
    expect(result.matched).toHaveLength(0);
  });
});

describe("vestTotals", () => {
  test("adds up the awards released that day", () => {
    const totals = vestTotals(
      event("2026-06-20", [
        award(400, {
          fairMarketValue: 25.5,
          sharesWithheldForTaxes: 160,
          netSharesDeposited: 240,
          taxes: 4080,
        }),
        award(200, {
          fairMarketValue: 25.5,
          sharesWithheldForTaxes: 80,
          netSharesDeposited: 120,
          taxes: 2040,
        }),
      ]),
    );
    expect(totals.shares).toBe(600);
    expect(totals.grossValue).toBeCloseTo(15_300, 2);
    expect(totals.sharesWithheld).toBe(240);
    expect(totals.netShares).toBe(360);
    expect(totals.taxes).toBeCloseTo(6120, 2);
  });
});
