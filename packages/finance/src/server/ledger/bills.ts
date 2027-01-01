import type { Bill, BillsMonth, Plan, Schedule } from "./bill-types.ts";
import { billFees } from "@shepherdjerred/finance/server/benefits/report.ts";
import { detectBills, merchantKey, paymentsOf } from "./bills-detection.ts";
import { manualBills, feeBills, LATE_DAYS } from "./bills-schedules.ts";
/** Regular payments this month, found from how often each merchant charges. */

import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import {
  lastDayOfMonth,
  shiftYearMonth,
} from "@shepherdjerred/finance/engine/months.ts";
import {
  addCadenceToDate,
  type DetectedRecurringSeries,
  diffDays,
  findPriceChange,
  hasSteadyPrice,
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

/** A price change older than this is no longer news. */
const PRICE_NEWS_DAYS = 100;
/** A yearly bill needs the two charges before the one that is due. */
const YEARLY_HISTORY_MONTHS = 25;

export type BillReports = {
  readonly get: () => Promise<BillsMonth>;
  readonly save: (data: Schedule) => Promise<void>;
};

const annualFactor = {
  weekly: 52,
  biweekly: 26,
  monthly: 12,
  quarterly: 4,
  annual: 1,
};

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

function summary(now: string, plans: Plan[], rows: Bill[]): BillsMonth {
  const month = now.slice(0, 7);
  const bills = rows.toSorted((a, b) => a.date.localeCompare(b.date));
  const end = lastDayOfMonth(month);
  const due = bills.filter(
    (bill) => bill.status !== "paid" && bill.date <= end,
  );
  const paid = bills.filter((bill) => bill.status === "paid").toReversed();
  const active = plans.filter((p) => p.active && !p.possible);
  return {
    today: now,
    month,
    due,
    paid,
    later: bills.filter((bill) => bill.status !== "paid" && bill.date > end),
    dueTotal: total(due),
    paidTotal: total(paid),
    plans: plans.toSorted((a, b) => a.name.localeCompare(b.name)),
    annualTotal: centsToDollars(
      sumCents(
        active.map(
          (p) => dollarsToCents(p.amount) * BigInt(annualFactor[p.cadence]),
        ),
      ),
    ),
  };
}

export function createBillReports(
  prisma: FinancePrismaClient,
  today: () => Date,
): BillReports {
  return {
    async save(schedule) {
      const { id, name, amount, cadence, nextDueDate, active } = schedule;
      const key = id ?? merchantKey(name);
      const data = {
        name,
        expectedAmountCents: dollarsToCents(amount),
        cadence,
        nextDueDate: new Date(nextDueDate + "T00:00:00Z"),
        isActive: active,
        isAutoDetected: false,
      };
      await prisma.$transaction(async (tx) => {
        await tx.recurringSeries.upsert({
          where: { id: key },
          create: { id: key, ...data },
          update: data,
        });
        await tx.auditEvent.create({
          data: {
            actor: "workbench",
            entityId: key,
            entityType: "bill",
            action: "bills.save",
            after: { name, amount, cadence, nextDueDate, active },
          },
        });
      });
    },
    async get() {
      const day = today();
      const now = formatFullDate(day);
      const month = formatMonthKey(day);
      const start = new Date(
        shiftYearMonth(month, -YEARLY_HISTORY_MONTHS) + "-01T00:00:00Z",
      );
      const [flows, fees, saved] = await Promise.all([
        loadLedgerFlows(prisma, { start, end: day }),
        billFees(prisma, day, start),
        prisma.recurringSeries.findMany(),
      ]);
      const payments = paymentsOf(
        flows,
        new Set(fees.flatMap(({ fees: charges }) => charges.map((p) => p.id))),
      );
      const { plans, bills } = feeBills(fees, now, saved);
      const rest = manualBills(saved, payments, now, { bills, plans });
      const byId = new Map(rest.map((row) => [row.id, row]));
      const rowOf = (charge: RecurringCharge | undefined): LedgerFlow => {
        const row = byId.get(charge?.id ?? "");
        if (row === undefined)
          throw new Error("A charge must come from a transaction");
        return row;
      };
      for (const { id, series, possible } of detectBills(rest, month)) {
        if (diffDays(series.nextDueDate, now) > LATE_DAYS) continue;
        plans.push({
          id,
          name: series.merchantName,
          amount: centsToDollars(-series.lastAmountCents),
          cadence: series.cadence,
          nextDueDate: series.nextDueDate,
          variable: !hasSteadyPrice(series.charges),
          active: true,
          possible,
        });
        if (!possible)
          bills.push(
            ...toBills({ ...series, normalizedMerchant: id }, rowOf, now),
          );
      }
      return summary(now, plans, bills);
    },
  };
}
