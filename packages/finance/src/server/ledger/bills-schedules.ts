import type { RecurringSeries } from "#generated/prisma/client.ts";
import {
  addCadenceToDate,
  diffDays,
} from "@shepherdjerred/finance/engine/recurring.ts";
import { lastDayOfMonth } from "@shepherdjerred/finance/engine/months.ts";
import {
  formatFullDate,
  centsToDollars,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { billFees } from "@shepherdjerred/finance/server/benefits/report.ts";
import type { LedgerFlow } from "./flows.ts";
import { matchesPlan, unmetered } from "./bills-detection.ts";
import type { Plan, Bill } from "./bill-types.ts";

export const LATE_DAYS = 10;

function storedPlan(row: RecurringSeries): Plan {
  if (row.nextDueDate === null) throw new Error("Saved bill has no due date");
  return {
    id: row.id,
    name: row.name,
    cadence: row.cadence,
    amount: centsToDollars(row.expectedAmountCents),
    nextDueDate: formatFullDate(row.nextDueDate),
    active: row.isActive,
    possible: false,
    variable: false,
  };
}

type Payment = {
  date: string;
  account: string;
  amount: number;
  transactionId: string;
};

function rowsFor(plan: Plan, charges: Payment[], today: string) {
  if (!plan.active || plan.possible) return [];
  const month = today.slice(0, 7);
  const account = charges.at(-1)?.account ?? "";
  const shared = {
    merchant: plan.name,
    category: "Recurring",
    account,
    cadence: plan.cadence,
    isEstimate: false,
    priceChange: null,
  };
  const paid = charges.filter((c) => c.date.startsWith(month));
  const bills = paid.map((p, index): Bill => ({
    ...shared,
    ...p,
    id: plan.id + ":paid:" + p.transactionId + ":" + String(index),
    status: "paid",
  }));

  let date = plan.nextDueDate;
  do {
    if (date > lastDayOfMonth(month) && bills.length > 0) break;
    bills.push({
      ...shared,
      id: plan.id + ":due:" + date,
      status: date < today ? "late" : "due",
      amount: plan.amount,
      transactionId: null,
      date,
    });
    date = addCadenceToDate(date, plan.cadence);
    // If a manual bill has stopped posting, retain the outstanding payment for review.
    if (plan.nextDueDate < month + "-01") break;
  } while (date <= lastDayOfMonth(month));
  return bills;
}

function advance(plan: Plan, charges: Payment[]): Plan {
  let date = plan.nextDueDate;
  const tolerance =
    plan.cadence === "weekly" ? 2 : plan.cadence === "biweekly" ? 4 : 7;
  for (const c of charges) {
    if (diffDays(c.date, date) > tolerance) continue;
    while (addCadenceToDate(date, plan.cadence) <= c.date)
      date = addCadenceToDate(date, plan.cadence);
    date = addCadenceToDate(date, plan.cadence);
  }
  return { ...plan, nextDueDate: date };
}

export function feeBills(
  fees: Awaited<ReturnType<typeof billFees>>,
  today: string,
  saved: RecurringSeries[],
) {
  const plans: Plan[] = [];
  const bills: Bill[] = [];
  for (const { item, fees: history } of fees) {
    const id = "fee:" + item.account.id;
    const row = saved.find((r) => r.id === id);
    const amount =
      item.price ?? (item.lastFee === undefined ? 0 : -item.lastFee.amount);
    const charges = history
      .toSorted((a, b) => a.date.localeCompare(b.date))
      .filter((c) => c.amount < 0)
      .map((c) => ({
        date: c.date,
        amount: centsToDollars(BigInt(-c.amount)),
        account: item.account.name,
        transactionId: c.id,
      }));
    const due = item.renewal;
    if (due === null || amount <= 0) continue;
    const plan: Plan =
      row === undefined
        ? {
            id,
            name: item.name,
            amount: centsToDollars(BigInt(amount)),
            cadence: item.billing === "month" ? "monthly" : "annual",
            active: true,
            variable: false,
            nextDueDate: due,
            possible: diffDays(due, today) > LATE_DAYS,
          }
        : advance(storedPlan(row), charges);
    plans.push(plan);
    bills.push(...rowsFor(plan, charges, today));
  }
  return { plans, bills };
}

/** A second purchase from a subscription provider need not be another bill. */
function scheduledPayments(plan: RecurringSeries, group: LedgerFlow[]) {
  if (plan.cadence !== "monthly") return group;
  const months = Map.groupBy(group, (row) => row.date.slice(0, 7));
  const rows: LedgerFlow[] = [];
  for (const candidates of months.values()) {
    const matches =
      candidates.length === 1
        ? candidates
        : candidates.filter(
            (row) => -row.amountCents === plan.expectedAmountCents,
          );
    if (matches.length === 1) rows.push(...matches);
  }
  return rows;
}

export function manualBills(
  saved: RecurringSeries[],
  payments: LedgerFlow[],
  today: string,
  { bills, plans }: { bills: Bill[]; plans: Plan[] },
) {
  let available = payments;
  for (const row of saved
    .filter((r) => !r.isAutoDetected && r.id.startsWith("bill:"))
    .toSorted((a, b) => b.id.length - a.id.length)) {
    const matches = (p: LedgerFlow) => {
      if (!unmetered(p)) return false;
      return matchesPlan(p, row.id);
    };
    const group = available.filter((p) => matches(p));
    available = available.filter((p) => !matches(p));
    const charges = scheduledPayments(row, group)
      .toSorted((a, b) => a.date.localeCompare(b.date))
      .map((p) => ({
        account: p.accountName,
        date: p.date,
        amount: centsToDollars(-p.amountCents),
        transactionId: p.transactionId,
      }));
    const plan = advance(storedPlan(row), charges);
    plans.push(plan);
    bills.push(...rowsFor(plan, charges, today));
  }
  return available;
}
