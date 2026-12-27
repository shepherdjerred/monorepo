/**
 * Exact monthly P&I loan amortization math (Audi S4, Edfinancial, mortgages).
 * Pure TypeScript — zero DB, DOM, or React dependencies, zero floating-point math.
 */

import { shiftYearMonth } from "./cashflow.ts";
import { type Cents, divideRoundHalfUp, minCents } from "./money.ts";

export type LoanSplitInput = {
  readonly principalCents: Cents;
  readonly aprBps: number; // annual percentage rate in basis points (e.g. 549 = 5.49%)
  readonly monthlyPaymentCents: Cents; // scheduled P&I payment
  readonly escrowCents?: Cents;
  readonly extraPrincipalCents?: Cents;
};

export type LoanSplitResult = {
  readonly startingPrincipalCents: Cents;
  readonly interestCents: Cents;
  readonly scheduledPrincipalCents: Cents;
  readonly extraPrincipalCents: Cents;
  readonly totalPrincipalCents: Cents;
  readonly escrowCents: Cents;
  readonly totalPaymentCents: Cents;
  readonly endingPrincipalCents: Cents;
};

export type LoanPayoffInput = {
  readonly principalCents: Cents;
  readonly aprBps: number;
  readonly monthlyPaymentCents: Cents;
  readonly startMonth: string; // YYYY-MM
  readonly escrowCents?: Cents;
  readonly extraMonthlyCents?: Cents;
  readonly maxMonths?: number;
};

export type LoanScheduleRow = LoanSplitResult & {
  readonly monthNumber: number;
  readonly month: string;
  readonly cumulativeInterestCents: Cents;
  readonly cumulativePrincipalCents: Cents;
};

export type LoanPayoffProjection = {
  readonly schedule: readonly LoanScheduleRow[];
  readonly payoffMonth: string;
  readonly totalMonths: number;
  readonly totalInterestCents: Cents;
  readonly totalPrincipalCents: Cents;
  readonly totalEscrowCents: Cents;
  readonly totalPaidCents: Cents;
  readonly endingPrincipalCents: Cents;
};

export type ExtraPaymentComparison = {
  readonly baseline: LoanPayoffProjection;
  readonly accelerated: LoanPayoffProjection;
  readonly monthsSaved: number;
  readonly interestSavedCents: Cents;
};

const BPS_PER_YEAR = 120_000n; // 10,000 bps * 12 months

/** Computes one month's interest in cents using exact half-up bigint math. */
export function computeMonthlyInterestCents(
  principalCents: Cents,
  aprBps: number,
): Cents {
  if (principalCents < 0n) {
    throw new RangeError("Principal must be non-negative");
  }
  if (!Number.isInteger(aprBps) || aprBps < 0) {
    throw new RangeError("APR in basis points must be a non-negative integer");
  }
  if (principalCents === 0n || aprBps === 0) {
    return 0n;
  }
  return divideRoundHalfUp(principalCents * BigInt(aprBps), BPS_PER_YEAR);
}

/**
 * Computes the exact Principal & Interest split for a single monthly loan payment.
 * Never overpays principal below $0.00.
 */
export function computeLoanSplit(input: LoanSplitInput): LoanSplitResult {
  const {
    principalCents,
    aprBps,
    monthlyPaymentCents,
    escrowCents = 0n,
    extraPrincipalCents = 0n,
  } = input;

  if (principalCents < 0n) {
    throw new RangeError("Principal must be non-negative");
  }
  if (monthlyPaymentCents <= 0n && principalCents > 0n) {
    throw new RangeError("Monthly payment must be positive");
  }
  if (escrowCents < 0n || extraPrincipalCents < 0n) {
    throw new RangeError("Escrow and extra principal must be non-negative");
  }

  if (principalCents === 0n) {
    return {
      startingPrincipalCents: 0n,
      interestCents: 0n,
      scheduledPrincipalCents: 0n,
      extraPrincipalCents: 0n,
      totalPrincipalCents: 0n,
      escrowCents: 0n,
      totalPaymentCents: 0n,
      endingPrincipalCents: 0n,
    };
  }

  const interestCents = computeMonthlyInterestCents(principalCents, aprBps);
  const availableForScheduledPrincipal =
    monthlyPaymentCents > interestCents
      ? monthlyPaymentCents - interestCents
      : 0n;
  const scheduledPrincipalCents = minCents(
    principalCents,
    availableForScheduledPrincipal,
  );
  const remainingAfterScheduled = principalCents - scheduledPrincipalCents;
  const appliedExtraPrincipalCents = minCents(
    remainingAfterScheduled,
    extraPrincipalCents,
  );
  const totalPrincipalCents =
    scheduledPrincipalCents + appliedExtraPrincipalCents;
  const endingPrincipalCents = principalCents - totalPrincipalCents;
  const totalPaymentCents = interestCents + totalPrincipalCents + escrowCents;

  return {
    startingPrincipalCents: principalCents,
    interestCents,
    scheduledPrincipalCents,
    extraPrincipalCents: appliedExtraPrincipalCents,
    totalPrincipalCents,
    escrowCents,
    totalPaymentCents,
    endingPrincipalCents,
  };
}

/**
 * Projects a complete monthly amortization schedule until the loan reaches $0.00.
 * Throws if the monthly payment fails to reduce principal (negative amortization).
 */
export function projectLoanPayoff(
  input: LoanPayoffInput,
): LoanPayoffProjection {
  const {
    principalCents,
    aprBps,
    monthlyPaymentCents,
    startMonth,
    escrowCents = 0n,
    extraMonthlyCents = 0n,
    maxMonths = 600,
  } = input;

  if (principalCents === 0n) {
    return {
      schedule: [],
      payoffMonth: startMonth,
      totalMonths: 0,
      totalInterestCents: 0n,
      totalPrincipalCents: 0n,
      totalEscrowCents: 0n,
      totalPaidCents: 0n,
      endingPrincipalCents: 0n,
    };
  }

  const schedule: LoanScheduleRow[] = [];
  let remaining = principalCents;
  let cumulativeInterestCents = 0n;
  let cumulativePrincipalCents = 0n;
  let totalEscrowCents = 0n;
  let totalPaidCents = 0n;

  for (
    let monthIndex = 0;
    monthIndex < maxMonths && remaining > 0n;
    monthIndex += 1
  ) {
    const split = computeLoanSplit({
      principalCents: remaining,
      aprBps,
      monthlyPaymentCents,
      escrowCents,
      extraPrincipalCents: extraMonthlyCents,
    });

    if (split.totalPrincipalCents === 0n) {
      throw new RangeError(
        `Monthly payment (${String(monthlyPaymentCents)} cents) does not exceed monthly interest (${String(split.interestCents)} cents); loan will not amortize`,
      );
    }

    cumulativeInterestCents += split.interestCents;
    cumulativePrincipalCents += split.totalPrincipalCents;
    totalEscrowCents += split.escrowCents;
    totalPaidCents += split.totalPaymentCents;
    remaining = split.endingPrincipalCents;

    schedule.push({
      ...split,
      monthNumber: monthIndex + 1,
      month: shiftYearMonth(startMonth, monthIndex),
      cumulativeInterestCents,
      cumulativePrincipalCents,
    });
  }

  if (remaining > 0n) {
    throw new RangeError(
      `Loan did not pay off within ${String(maxMonths)} months (remaining: ${String(remaining)} cents)`,
    );
  }

  const lastRow = schedule.at(-1);
  return {
    schedule,
    payoffMonth: lastRow?.month ?? startMonth,
    totalMonths: schedule.length,
    totalInterestCents: cumulativeInterestCents,
    totalPrincipalCents: cumulativePrincipalCents,
    totalEscrowCents,
    totalPaidCents,
    endingPrincipalCents: remaining,
  };
}

export function comparePayoffWithExtra(
  input: LoanPayoffInput,
  extraMonthlyCents: Cents,
): ExtraPaymentComparison {
  const baseline = projectLoanPayoff(input);
  const accelerated = projectLoanPayoff({
    ...input,
    extraMonthlyCents: (input.extraMonthlyCents ?? 0n) + extraMonthlyCents,
  });
  return {
    baseline,
    accelerated,
    monthsSaved: baseline.totalMonths - accelerated.totalMonths,
    interestSavedCents:
      baseline.totalInterestCents - accelerated.totalInterestCents,
  };
}
