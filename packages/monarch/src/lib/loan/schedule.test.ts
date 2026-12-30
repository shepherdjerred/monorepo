import { describe, expect, test } from "vitest";
import { deriveLoanSchedule } from "./schedule.ts";
import type { LoanBalance, LoanPayment } from "./types.ts";

function balances(loanId: string, points: [string, number][]): LoanBalance[] {
  return points.map(([asOf, outstandingPrincipal]) => ({
    loanId,
    asOf,
    outstandingPrincipal,
  }));
}

function payments(loanId: string, points: [string, number][]): LoanPayment[] {
  return points.map(([date, amount]) => ({ loanId, date, amount }));
}

describe("deriveLoanSchedule", () => {
  // Synthetic amortization figures. The principal share rising month over
  // month reflects a typical amortization curve.
  test("splits a payment the way the balance says it was applied", () => {
    const { splits, gaps } = deriveLoanSchedule(
      balances("LN-10001", [
        ["2022-06-30", 20_000],
        ["2022-07-30", 19_699.5],
        ["2022-08-30", 19_394.25],
      ]),
      payments("LN-10001", [
        ["2022-07-22", 500.25],
        ["2022-08-22", 500.25],
      ]),
    );
    expect(gaps).toHaveLength(0);
    expect(splits).toEqual([
      {
        loanId: "LN-10001",
        date: "2022-07-22",
        amount: 500.25,
        principal: 300.5,
        interest: 199.75,
        balanceAfter: 19_699.5,
        origin: "derived",
      },
      {
        loanId: "LN-10001",
        date: "2022-08-22",
        amount: 500.25,
        principal: 305.25,
        interest: 195,
        balanceAfter: 19_394.25,
        origin: "derived",
      },
    ]);
  });

  test("the legs always sum to the payment", () => {
    const { splits } = deriveLoanSchedule(
      balances("LN-10002", [
        ["2026-07-29", 15_000.5],
        ["2026-08-29", 14_150.25],
      ]),
      payments("LN-10002", [["2026-08-04", 1000.5]]),
    );
    const [split] = splits;
    expect(split?.principal).toBe(850.25);
    expect(split?.interest).toBe(150.25);
    expect((split?.principal ?? 0) + (split?.interest ?? 0)).toBeCloseTo(
      1000.5,
      2,
    );
  });

  test("two payments in one window are reported, not apportioned", () => {
    // A lump payment alongside the scheduled one: the two share a single
    // balance drop and there is no honest way to divide it.
    const { splits, gaps } = deriveLoanSchedule(
      balances("LN-10002", [
        ["2026-06-01", 20_000],
        ["2026-07-01", 14_000],
      ]),
      payments("LN-10002", [
        ["2026-06-25", 5000],
        ["2026-06-05", 1000.5],
      ]),
    );
    expect(splits).toHaveLength(0);
    expect(gaps[0]?.reason).toContain("2 payments");
  });

  test("a window with no payment yields nothing and no complaint", () => {
    const { splits, gaps } = deriveLoanSchedule(
      balances("L1", [
        ["2026-01-01", 1000],
        ["2026-02-01", 1000],
      ]),
      [],
    );
    expect(splits).toHaveLength(0);
    expect(gaps).toHaveLength(0);
  });

  // The bug that prompted the guards: one loan's balances differenced against
  // another loan's payment. Principal exceeded the amount paid, which is
  // impossible, and an earlier draft happily reported negative interest.
  test("never reports principal larger than the payment", () => {
    const { splits, gaps } = deriveLoanSchedule(
      balances("LN-10003", [
        ["2025-08-21", 15_000],
        ["2025-09-21", 14_300],
      ]),
      payments("LN-10003", [["2025-09-10", 500]]),
    );
    expect(splits).toHaveLength(0);
    expect(gaps[0]?.reason).toContain("exceeds");
  });

  test("a balance that did not fall is reported", () => {
    const { splits, gaps } = deriveLoanSchedule(
      balances("L1", [
        ["2026-01-01", 1000],
        ["2026-02-01", 1010],
      ]),
      payments("L1", [["2026-01-15", 50]]),
    );
    expect(splits).toHaveLength(0);
    expect(gaps[0]?.reason).toContain("did not fall");
  });

  test("keeps concurrent loans apart", () => {
    const { splits } = deriveLoanSchedule(
      [
        ...balances("A", [
          ["2026-01-01", 5000],
          ["2026-02-01", 4600],
        ]),
        ...balances("B", [
          ["2026-01-01", 9000],
          ["2026-02-01", 8100],
        ]),
      ],
      [
        ...payments("A", [["2026-01-15", 500]]),
        ...payments("B", [["2026-01-20", 1000]]),
      ],
    );
    expect(splits).toEqual([
      expect.objectContaining({ loanId: "A", principal: 400, interest: 100 }),
      expect.objectContaining({ loanId: "B", principal: 900, interest: 100 }),
    ]);
  });

  test("clamps a sub-cent negative interest so the legs still sum", () => {
    const { splits } = deriveLoanSchedule(
      balances("L1", [
        ["2026-01-01", 1000],
        ["2026-02-01", 899.996],
      ]),
      payments("L1", [["2026-01-15", 100]]),
    );
    expect(splits[0]?.interest).toBe(0);
  });
});
