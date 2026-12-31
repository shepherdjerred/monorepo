/**
 * What is unusual about a transaction, judged only by the ones before it.
 * Pure TypeScript: no database, no clock.
 */

import { absCents, type Cents, medianCents } from "./money.ts";
import {
  addCadenceToDate,
  detectRecurringSeries,
  diffDays,
  findPriceChange,
} from "./recurring.ts";

export type SurpriseInput = {
  readonly id: string;
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents;
  readonly merchantName: string;
  /** Moving your own money: only a repeat of it can be a surprise. */
  readonly isMove: boolean;
};

export type Surprise =
  | {
      readonly kind: "duplicate";
      readonly otherId: string;
      readonly otherDate: string;
    }
  | {
      readonly kind: "price_rise";
      readonly fromCents: Cents;
      readonly toCents: Cents;
    }
  | { readonly kind: "larger"; readonly usualCents: Cents }
  | { readonly kind: "first_time" };

/** Most worrying first. */
const SEVERITY: Readonly<Record<Surprise["kind"], number>> = {
  duplicate: 4,
  price_rise: 3,
  larger: 2,
  first_time: 1,
};

/** A bank reports the same purchase twice within a few days, if it does. */
const DUPLICATE_DAYS = 3;
/** Repeats a merchant must have made before for one more to be its habit. */
const HABITUAL_REPEATS = 2;
/** Less history than this, and every shop would be a new one. */
const MIN_HISTORY_DAYS = 90;
/** A bill can post this long after it was due. */
const LATE_DAYS = 10;
const MIN_VISITS = 4;
const LARGER_FACTOR = 2n;
const LARGER_BY_CENTS = 2000n;
/** At most one visit in this many was as large. */
const RARE_ONE_IN = 20;

/** Store and terminal numbers change between visits to one merchant. */
export function merchantKey(name: string): string {
  const words = name
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word !== "");
  const named = words.filter((word) => !/\d{3}/u.test(word));
  return (named.length === 0 ? words : named).join(" ");
}

/** Refunds and purchases are judged apart: they have different sizes. */
function groupKey(row: SurpriseInput): string {
  return `${row.amountCents < 0n ? "out" : "in"}:${merchantKey(row.merchantName)}`;
}

function isRepeatOf(row: SurpriseInput, other: SurpriseInput): boolean {
  return (
    row.accountId === other.accountId &&
    row.amountCents === other.amountCents &&
    diffDays(other.date, row.date) <= DUPLICATE_DAYS
  );
}

function findDuplicate(
  row: SurpriseInput,
  before: readonly SurpriseInput[],
): Surprise | null {
  const other = before.findLast((earlier) => isRepeatOf(row, earlier));
  if (other === undefined) return null;
  // Two bus fares a day are a habit, not a mistake.
  const repeats = before.filter(
    (earlier, index) =>
      earlier.amountCents === row.amountCents &&
      before.slice(0, index).some((first) => isRepeatOf(earlier, first)),
  );
  return repeats.length >= HABITUAL_REPEATS
    ? null
    : { kind: "duplicate", otherId: other.id, otherDate: other.date };
}

function findPriceRise(
  row: SurpriseInput,
  before: readonly SurpriseInput[],
): Surprise | null {
  if (row.amountCents >= 0n) return null;
  const previous = before.at(-1);
  const [series] = detectRecurringSeries([...before, row]);
  if (series === undefined || previous === undefined) return null;
  // Coming back long after it stopped is a visit, not the next bill.
  const due = addCadenceToDate(previous.date, series.cadence);
  if (diffDays(due, row.date) > LATE_DAYS) return null;
  const change = findPriceChange(series.charges);
  return change !== null &&
    change.since === row.date &&
    change.currentCents > change.previousCents
    ? {
        kind: "price_rise",
        fromCents: change.previousCents,
        toCents: change.currentCents,
      }
    : null;
}

function findLarger(
  row: SurpriseInput,
  before: readonly SurpriseInput[],
): Surprise | null {
  if (before.length < MIN_VISITS) return null;
  const size = absCents(row.amountCents);
  const sizes = before.map((earlier) => absCents(earlier.amountCents));
  const usualCents = medianCents(sizes);
  const asLarge = sizes.filter((earlier) => earlier >= size).length;
  return size >= usualCents * LARGER_FACTOR &&
    size - usualCents >= LARGER_BY_CENTS &&
    asLarge * RARE_ONE_IN <= sizes.length
    ? { kind: "larger", usualCents }
    : null;
}

function judge(
  row: SurpriseInput,
  before: readonly SurpriseInput[],
  firstDate: string,
): readonly Surprise[] {
  const duplicate = findDuplicate(row, before);
  if (row.isMove) return duplicate === null ? [] : [duplicate];
  const priceRise = findPriceRise(row, before);
  const isFirst =
    before.length === 0 && diffDays(firstDate, row.date) >= MIN_HISTORY_DAYS;
  return [
    duplicate,
    priceRise,
    // The new price already says it is larger.
    priceRise === null ? findLarger(row, before) : null,
    isFirst ? { kind: "first_time" as const } : null,
  ].filter((surprise) => surprise !== null);
}

/**
 * Looks at each wanted row against everything before it. `ledger` holds every
 * transaction, oldest first, the wanted ones included.
 */
export function findSurprises(
  ledger: readonly SurpriseInput[],
  wanted: ReadonlySet<string>,
): ReadonlyMap<string, readonly Surprise[]> {
  const found = new Map<string, readonly Surprise[]>();
  const [first] = ledger;
  if (first === undefined) return found;
  const groups = Map.groupBy(ledger, (row) => groupKey(row));
  for (const rows of groups.values()) {
    for (const [index, row] of rows.entries()) {
      if (wanted.has(row.id)) {
        found.set(row.id, judge(row, rows.slice(0, index), first.date));
      }
    }
  }
  return found;
}

/** Higher means look at it sooner; zero means nothing is unusual. */
export function severityOf(surprises: readonly Surprise[]): number {
  return Math.max(0, ...surprises.map(({ kind }) => SEVERITY[kind]));
}
