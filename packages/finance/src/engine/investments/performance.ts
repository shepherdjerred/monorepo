import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import {
  lastDayOfMonth,
  monthsBetween,
} from "@shepherdjerred/finance/engine/months.ts";
import { accountFlows, type Activity, type CashFlow } from "./cash.ts";

type Reading = { date: string; cents: bigint };

function days(first: string, last: string) {
  return (Date.parse(last) - Date.parse(first)) / 86_400_000;
}

/** Link subperiods ending on cash flow days using the closing valuation
 * after the flow. With less granular data use day-weighted Modified Dietz. */
function measure(
  start: Reading,
  end: Reading,
  readings: Map<string, bigint>,
  flows: CashFlow[],
) {
  const change = sumCents(flows.map((flow) => flow.cents));
  const gain = end.cents - start.cents - change;
  const daily = new Map<string, bigint>();
  let weighted = Number(start.cents);
  for (const flow of flows) {
    daily.set(flow.date, (daily.get(flow.date) ?? 0n) + flow.cents);
    weighted +=
      (Number(flow.cents) * days(flow.date, end.date)) /
      days(start.date, end.date);
  }
  if (!daily.has(end.date)) daily.set(end.date, 0n);
  let base = start.cents;
  let factor = 1;
  for (const [date, amount] of daily) {
    const close = readings.get(date);
    if (close === undefined)
      return {
        gain,
        estimated: true,
        rate: weighted > 0 ? Number(gain) / weighted : null,
      };
    if (base <= 0n) return { gain, estimated: false, rate: null };
    factor *= Number(close - amount) / Number(base);
    base = close;
  }
  return { gain, estimated: false, rate: factor - 1 };
}

const dollars = (amount: bigint) => Number(amount) / 100;
function totals(entries: CashFlow[]) {
  const sum = (key: CashFlow["bucket"]) =>
    sumCents(entries.filter((f) => f.bucket === key).map((f) => f.cents));
  const employee = sum("employee");
  const employer = sum("employer");
  const contributions = employee + employer + sum("unassigned");
  return {
    employee: dollars(employee),
    employer: dollars(employer),
    contributions: dollars(contributions),
    other: dollars(sum("other")),
  };
}

function returnsFor(
  start: Reading | undefined,
  current: Reading | undefined,
  entries: CashFlow[],
  { flows, values }: { flows: CashFlow[]; values: Map<string, bigint> },
) {
  if (
    start === undefined ||
    current === undefined ||
    start.cents <= 0n ||
    entries.some((f) => f.date > current.date)
  )
    return null;
  const interval = flows.filter(
    (f) => f.date > start.date && f.date <= current.date,
  );
  if (interval.some((f) => f.bucket === "unknown")) return null;
  return measure(start, current, values, interval);
}

function monthReading(
  readings: readonly Reading[],
  month: string,
  today: string,
) {
  const monthEnd = lastDayOfMonth(month);
  const end = readings.findLast((row) => row.date.startsWith(month));
  const cutoff = monthEnd < today ? monthEnd : today;
  return end !== undefined && days(end.date, cutoff) <= 4 ? end : undefined;
}

/** Monthly returns need both endpoints and visible activity coverage. A gap
 * starts a new comparable series rather than crediting missing cash as growth. */
export function performance(
  readings: readonly Reading[],
  activity: readonly Activity[],
  today: string,
) {
  const values = new Map(readings.map((row) => [row.date, row.cents]));
  const first = readings[0];
  const last = readings.at(-1);
  if (first === undefined || last === undefined) return [];
  const flows = accountFlows(activity);
  const firstTrade = activity.map((row) => row.date).toSorted()[0];
  const recurring = flows.some(
    (f) =>
      f.bucket === "unassigned" ||
      f.bucket === "employee" ||
      f.bucket === "employer",
  );
  let prior: Reading | undefined;
  return monthsBetween(first.date.slice(0, 7), last.date.slice(0, 7)).map(
    (month) => {
      const current = monthReading(readings, month, today);
      const start = prior;
      prior = current;
      const entries = flows.filter((f) => f.date.startsWith(month));
      const cash = totals(entries);
      const covered =
        firstTrade !== undefined && firstTrade.slice(0, 7) <= month;
      const known =
        covered &&
        (!recurring || entries.length > 0) &&
        !entries.some((f) => f.bucket === "unknown");
      const result = known
        ? returnsFor(start, current, entries, { flows, values })
        : null;
      return {
        month,
        asOf: current?.date ?? null,
        value: current === undefined ? null : dollars(current.cents),
        cash: known ? cash : null,
        growth: result === null ? null : dollars(result.gain),
        rate: result?.rate ?? null,
        estimated: result?.estimated ?? false,
      };
    },
  );
}
