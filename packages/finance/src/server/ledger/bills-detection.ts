import { shiftYearMonth } from "@shepherdjerred/finance/engine/months.ts";
import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import {
  detectRecurringSeries,
  hasSteadyPrice,
  normalizeMerchantKey,
  type DetectedRecurringSeries,
} from "@shepherdjerred/finance/engine/recurring.ts";
import { aiKind } from "./spending.ts";
import type { LedgerFlow } from "./flows.ts";

type Candidate = {
  id: string;
  series: DetectedRecurringSeries;
  possible: boolean;
};

export function merchantKey(name: string) {
  return "bill:" + encodeURIComponent(normalizeMerchantKey(name));
}

/** Keep the rent month independent of the funding date and the payment rail. */
export function paymentsOf(
  flows: readonly LedgerFlow[],
  reserved: Set<string>,
) {
  const payments = flows.filter(
    (row) =>
      row.pending !== true &&
      row.amountCents < 0n &&
      !reserved.has(row.transactionId) &&
      (row.flow === "spending" || row.flow === "debt_payment"),
  );
  const rent = payments.filter((row) => row.categoryName === "Rent");
  const months = Map.groupBy(
    rent,
    (row) => row.reportingMonth ?? row.date.slice(0, 7),
  );
  const others = payments.filter((row) => row.categoryName !== "Rent");
  for (const [month, parts] of months) {
    const first = parts[0];
    if (first !== undefined)
      others.push({
        ...first,
        date: month + "-01",
        merchantName: "Rent",
        amountCents: sumCents(parts.map((row) => row.amountCents)),
      });
  }
  return others;
}

const INCIDENTAL =
  /restaurant|bars|groceries|shopping|ride ?shares|food delivery/iu;

export function unmetered(row: LedgerFlow) {
  return (
    !/^(?:AI|Software)$/iu.test(row.categoryName) ||
    aiKind(
      [
        row.merchantName,
        row.originalStatement,
        ...(row.receiptSubjects ?? []),
      ].join(" "),
    ) !== "API & usage"
  );
}

function detect(rows: LedgerFlow[], since: string) {
  const recent = rows.filter((row) => row.date >= since);
  const [regular] = detectRecurringSeries(recent, { minOccurrences: 2 });
  if (regular !== undefined && regular.cadence !== "annual") return regular;
  return detectRecurringSeries(rows).find(
    (series) => series.cadence === "annual",
  );
}

/** A merchant may collect several monthly subscriptions plus irregular usage charges. */
function byPrice(group: LedgerFlow[], key: string, since: string) {
  const result: Candidate[] = [];
  for (const [price, items] of Map.groupBy(group, (row) => row.amountCents)) {
    const series = detect(items, since);
    if (series === undefined || series.occurrenceCount < 3) continue;
    const dates = new Set(series.charges.map((c) => c.date));
    if (dates.size !== series.charges.length) continue;
    result.push({
      id: key + ":" + String(price),
      series,
      possible: series.confidenceBps < 9000 && series.occurrenceCount < 6,
    });
  }
  return result;
}

function distinctDates(series: DetectedRecurringSeries) {
  return (
    new Set(series.charges.map((c) => c.date)).size === series.occurrenceCount
  );
}

function uncertain(series: DetectedRecurringSeries, rows: LedgerFlow[]) {
  const frequent = series.cadence === "weekly" || series.cadence === "biweekly";
  return (
    (series.occurrenceCount < 3 && series.cadence !== "annual") ||
    (!hasSteadyPrice(series.charges) &&
      (frequent || rows.some((row) => row.categoryName === "AI")))
  );
}

function dayOf(row: LedgerFlow) {
  return Number(row.date.slice(-2));
}

export function matchesPlan(row: LedgerFlow, id: string) {
  const key = merchantKey(row.merchantName);
  if (id === key || id === key + ":" + String(row.amountCents)) return true;
  const prefix = key + ":day:";
  return (
    id.startsWith(prefix) &&
    Math.abs(dayOf(row) - Number(id.slice(prefix.length))) <= 1
  );
}

/** A regular monthly invoice can vary in price and share a vendor with incidental purchases. */
function byDay(
  group: LedgerFlow[],
  key: string,
  since: string,
  plans: Candidate[],
) {
  const recent = group.filter((row) => row.date >= since);
  const days = [...Map.groupBy(recent, (r) => dayOf(r))].toSorted(
    (a, b) => b[1].length - a[1].length || a[0] - b[0],
  );
  const taken = new Set<number>();
  for (const [day, sameDay] of days) {
    if (sameDay.length < 3 || taken.has(day)) continue;
    const id = key + ":day:" + String(day);
    // Skip months where more than one payment could fill this slot.
    const candidates = recent.filter((r) => matchesPlan(r, id));
    const months = Map.groupBy(candidates, (r) => r.date.slice(0, 7));
    const rows = [...months.values()].filter((m) => m.length === 1).flat();
    if (rows.length * 5 < months.size * 4) continue;
    const series = detect(rows, since);
    if (series?.cadence !== "monthly" || series.occurrenceCount < 4) continue;
    const ids = new Set(rows.map((r) => r.id));
    const overlaps = plans.filter((p) =>
      p.series.charges.some((c) => c.id !== undefined && ids.has(c.id)),
    );
    if (
      overlaps.some((p) => p.series.occurrenceCount >= series.occurrenceCount)
    )
      continue;
    for (const p of overlaps) plans.splice(plans.indexOf(p), 1);
    plans.push({ id, series, possible: uncertain(series, rows) });
    for (let d = day - 2; d <= day + 2; d += 1) taken.add(d);
  }
}

function detectMerchantBills(
  id: string,
  group: LedgerFlow[],
  since: string,
): Candidate[] {
  const rows = group.filter((row) => unmetered(row));
  const series = detect(rows, since);
  const single =
    series !== undefined && distinctDates(series) ? series : undefined;
  // A change in monthly rent or subscription price is a single commitment.
  const parallel =
    single === undefined ||
    ((single.cadence === "weekly" || single.cadence === "biweekly") &&
      !hasSteadyPrice(single.charges));
  const plans = parallel ? byPrice(rows, id, since) : [];
  const incidental = group.some((row) => INCIDENTAL.test(row.categoryName));
  if (series === undefined && !incidental) byDay(rows, id, since, plans);
  if (plans.length > 0 && (single === undefined || plans.length > 1)) {
    return plans.map((plan) => ({
      ...plan,
      possible: incidental || plan.possible,
    }));
  }
  if (single === undefined) return [];
  return [
    { id, series: single, possible: incidental || uncertain(single, rows) },
  ];
}

export function detectBills(
  payments: LedgerFlow[],
  month: string,
): Candidate[] {
  const since = shiftYearMonth(month, -13) + "-01";
  const groups = Map.groupBy(payments, (row) => merchantKey(row.merchantName));
  return [...groups].flatMap(([id, group]) =>
    detectMerchantBills(id, group, since),
  );
}
