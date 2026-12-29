import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  comparePayoffWithExtra,
  computeLoanSplit,
  computeMonthlyInterestCents,
  projectLoanPayoff,
} from "./loan.ts";

describe("loan amortization engine", () => {
  test("computes exact P&I split for an auto loan (Audi S4) and compares extra payments", () => {
    const split = computeLoanSplit({
      principalCents: 3_500_000n, // $35,000.00
      aprBps: 549, // 5.49% APR
      monthlyPaymentCents: 75_000n, // $750.00/mo
    });

    expect(split.interestCents).toBe(16_013n); // $160.13
    expect(split.totalPrincipalCents).toBe(58_987n); // $589.87
    expect(split.endingPrincipalCents).toBe(3_441_013n);

    const comparison = comparePayoffWithExtra(
      {
        principalCents: 3_500_000n,
        aprBps: 549,
        monthlyPaymentCents: 75_000n,
        startMonth: "2026-05",
      },
      25_000n, // +$250/mo extra
    );

    expect(comparison.baseline.endingPrincipalCents).toBe(0n);
    expect(comparison.accelerated.endingPrincipalCents).toBe(0n);
    expect(comparison.monthsSaved).toBeGreaterThan(0);
    expect(comparison.interestSavedCents > 0n).toBe(true);
  });

  test("rejects negative amortization when payment cannot cover interest", () => {
    expect(() =>
      projectLoanPayoff({
        principalCents: 5_000_000n,
        aprBps: 600,
        monthlyPaymentCents: 20_000n, // monthly interest is $250
        startMonth: "2026-05",
      }),
    ).toThrow(/will not amortize/);
  });

  test("property: every valid amortizing loan reaches $0.00 with exact principal and payment conservation", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 10_000n, max: 50_000_000n }),
        fc.integer({ min: 0, max: 1800 }),
        fc.bigInt({ min: 1000n, max: 500_000n }),
        (principalCents, aprBps, extraOverInterest) => {
          const firstMonthInterest = computeMonthlyInterestCents(
            principalCents,
            aprBps,
          );
          // Ensure payment comfortably amortizes within maxMonths (600)
          const minPrincipalPerMonth = principalCents / 360n + 1n;
          const monthlyPaymentCents =
            firstMonthInterest + minPrincipalPerMonth + extraOverInterest;

          const projection = projectLoanPayoff({
            principalCents,
            aprBps,
            monthlyPaymentCents,
            startMonth: "2026-01",
          });

          expect(projection.endingPrincipalCents).toBe(0n);
          expect(projection.totalPrincipalCents).toBe(principalCents);
          expect(projection.totalPaidCents).toBe(
            projection.totalPrincipalCents +
              projection.totalInterestCents +
              projection.totalEscrowCents,
          );
          expect(projection.schedule.at(-1)?.endingPrincipalCents).toBe(0n);
        },
      ),
    );
  });
});
