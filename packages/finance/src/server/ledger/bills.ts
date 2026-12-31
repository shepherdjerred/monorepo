/** Regular payments this month, found from how often each merchant charges. */

import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import {
  lastDayOfMonth,
  shiftYearMonth,
} from "@shepherdjerred/finance/engine/months.ts";
import {
  addCadenceToDate,
  type DetectedRecurringSeries,
  detectRecurringSeries,
  diffDays,
  findPriceChange,
  hasSteadyPrice,
  type RecurringCadence,
  type RecurringCharge,
} from "@shepherdjerred/finance/engine/recurring.ts";
import {
  centsToDollars,
  dollarsToCents,
  formatFullDate,
  formatMonthKey,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { FinancePrismaClient } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { type LedgerFlow, loadLedgerFlows } from "./flows.ts";

/** Days a charge may run late before its series counts as ended. */
const LATE_DAYS = 10;
/** A price change older than this is no longer news. */
const PRICE_NEWS_DAYS = 100;
const HISTORY_MONTHS = 13;
/** A yearly bill needs the two charges before the one that is due. */
const YEARLY_HISTORY_MONTHS = 25;

export type BillStatus = "due" | "late" | "paid";

export type Bill = {
  readonly id: string;
  readonly merchant: string;
  readonly account: string;
  readonly category: string;
  readonly cadence: RecurringCadence;
  readonly status: BillStatus;
  /** When it was paid, or when it is expected. */
  readonly date: string; // YYYY-MM-DD
  /** Positive dollars. */
  readonly amount: number;
  /** The bill changes each time, so an unpaid amount is a guess. */
  readonly isEstimate: boolean;
  readonly priceChange: {
    readonly from: number;
    readonly to: number;
    readonly since: string;
  } | null;
  /** The transaction that paid it. */
  readonly transactionId: string | null;
};

export type BillsMonth = {
  readonly today: string;
  readonly month: string;
  /** Soonest first. */
  readonly due: readonly Bill[];
  /** Latest first. */
  readonly paid: readonly Bill[];
  /** Regular bills with nothing due this month, by next date. */
  readonly later: readonly Bill[];
  readonly dueTotal: number;
  readonly paidTotal: number;
};

export type BillReports = { readonly get: () => Promise<BillsMonth> };

/** A shop visited every week is a habit; a bill at that pace has one price. */
function isBill(series: DetectedRecurringSeries): boolean {
  const isFrequent =
    series.cadence === "weekly" || series.cadence === "biweekly";
  return (
    series.expectedAmountCents < 0n &&
    (!isFrequent || hasSteadyPrice(series.charges))
  );
}

function expectedDates(
  series: DetectedRecurringSeries,
  until: string,
): readonly string[] {
  const dates: string[] = [];
  let date = series.nextDueDate;
  while (date <= until) {
    dates.push(date);
    date = addCadenceToDate(date, series.cadence);
  }
  return dates;
}

function toBills(
  series: DetectedRecurringSeries,
  rowOf: (charge: RecurringCharge | undefined) => LedgerFlow,
  today: string,
): readonly Bill[] {
  const month = today.slice(0, 7);
  const last = rowOf(series.charges.at(-1));
  const change = findPriceChange(series.charges);
  const shared = {
    merchant: series.merchantName,
    account: last.accountName,
    category: last.categoryName,
    cadence: series.cadence,
    priceChange:
      change === null || diffDays(change.since, today) > PRICE_NEWS_DAYS
        ? null
        : {
            from: centsToDollars(change.previousCents),
            to: centsToDollars(change.currentCents),
            since: change.since,
          },
  };
  const paid = series.charges
    .filter((charge) => charge.date.startsWith(month))
    .map((charge, index): Bill => {
      const row = rowOf(charge);
      return {
        ...shared,
        id: `${series.normalizedMerchant}:paid:${charge.date}:${String(index)}`,
        status: "paid",
        date: charge.date,
        amount: centsToDollars(-charge.amountCents),
        isEstimate: false,
        account: row.accountName,
        transactionId: row.transactionId,
      };
    });
  if (diffDays(series.nextDueDate, today) > LATE_DAYS) return paid;

  const expected = (date: string): Bill => ({
    ...shared,
    id: `${series.normalizedMerchant}:due:${date}`,
    status: date < today ? "late" : "due",
    date,
    // The newest charge is the best guess for the next one.
    amount: centsToDollars(-series.lastAmountCents),
    isEstimate: !hasSteadyPrice(series.charges),
    transactionId: null,
  });
  const dates = expectedDates(series, lastDayOfMonth(month));
  return dates.length === 0 && paid.length === 0
    ? [expected(series.nextDueDate)]
    : [...paid, ...dates.map((date) => expected(date))];
}

function total(rows: readonly Bill[]): number {
  return centsToDollars(
    sumCents(rows.map((bill) => dollarsToCents(bill.amount))),
  );
}

export function createBillReports(
  prisma: FinancePrismaClient,
  today: () => Date,
): BillReports {
  return {
    async get() {
      const now = formatFullDate(today());
      const month = formatMonthKey(today());
      const flows = await loadLedgerFlows(prisma, {
        start: new Date(
          `${shiftYearMonth(month, -YEARLY_HISTORY_MONTHS)}-01T00:00:00.000Z`,
        ),
        end: today(),
      });
      const payments = flows.filter(
        (flow) => flow.flow === "spending" || flow.flow === "debt_payment",
      );
      const byId = new Map(payments.map((row) => [row.id, row]));
      const rowOf = (charge: RecurringCharge | undefined): LedgerFlow => {
        const row = byId.get(charge?.id ?? "");
        if (row === undefined) {
          throw new Error("A charge must come from a transaction");
        }
        return row;
      };
      // Only yearly bills look back further: an old price of a monthly one
      // says nothing about the next.
      const recentStart = `${shiftYearMonth(month, -HISTORY_MONTHS)}-01`;
      const recent = payments.filter((row) => row.date >= recentStart);
      const bills = [
        ...detectRecurringSeries(recent).filter(
          (series) => series.cadence !== "annual",
        ),
        ...detectRecurringSeries(payments).filter(
          (series) => series.cadence === "annual",
        ),
      ]
        .filter((series) => isBill(series))
        .flatMap((series) => toBills(series, rowOf, now))
        .toSorted((a, b) => a.date.localeCompare(b.date));

      const end = lastDayOfMonth(month);
      const unpaid = bills.filter((bill) => bill.status !== "paid");
      const due = unpaid.filter((bill) => bill.date <= end);
      const paid = bills.filter((bill) => bill.status === "paid").toReversed();
      return {
        today: now,
        month,
        due,
        paid,
        later: unpaid.filter((bill) => bill.date > end),
        dueTotal: total(due),
        paidTotal: total(paid),
      };
    },
  };
}
