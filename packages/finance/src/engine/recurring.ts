/**
 * Recurring series cadence detection, next due date estimation, and price-hike detection.
 * Pure TypeScript — zero DB, DOM, or React dependencies.
 */

import { absCents, type Cents, ratioBps } from "./money.ts";

export type RecurringCadence =
  | "weekly"
  | "biweekly"
  | "monthly"
  | "quarterly"
  | "annual";

export type RecurringTransactionInput = {
  readonly id?: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents;
  readonly merchantName: string;
  readonly accountId?: string;
  readonly categoryId?: string | null;
  readonly isTransfer?: boolean;
};

export type DetectedRecurringSeries = {
  readonly merchantName: string;
  readonly normalizedMerchant: string;
  readonly cadence: RecurringCadence;
  readonly expectedAmountCents: Cents;
  readonly lastAmountCents: Cents;
  readonly lastSeenDate: string;
  readonly nextDueDate: string;
  readonly occurrenceCount: number;
  readonly confidenceBps: number;
  readonly dates: readonly string[];
};

export type PriceChangeEvent = {
  readonly merchantName: string;
  readonly previousCents: Cents;
  readonly currentCents: Cents;
  readonly deltaCents: Cents;
  readonly deltaBps: number;
  readonly direction: "increase" | "decrease";
  readonly effectiveDate: string;
};

const DATE_PATTERN =
  /^(?<year>\d{4})-(?<month>0[1-9]|1[0-2])-(?<day>0[1-9]|[12]\d|3[01])$/;
const MS_PER_DAY = 86_400_000;

function parseIsoDateToUtcMs(isoDate: string): number {
  const match = DATE_PATTERN.exec(isoDate);
  if (match?.groups === undefined) {
    throw new RangeError(`Invalid ISO date (YYYY-MM-DD): "${isoDate}"`);
  }
  const year = Number(match.groups["year"]);
  const month = Number(match.groups["month"]);
  const day = Number(match.groups["day"]);
  return Date.UTC(year, month - 1, day);
}

function formatUtcMsToIsoDate(utcMs: number): string {
  const date = new Date(utcMs);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function diffDays(startIsoDate: string, endIsoDate: string): number {
  return Math.round(
    (parseIsoDateToUtcMs(endIsoDate) - parseIsoDateToUtcMs(startIsoDate)) /
      MS_PER_DAY,
  );
}

export function addCadenceToDate(
  isoDate: string,
  cadence: RecurringCadence,
): string {
  const match = DATE_PATTERN.exec(isoDate);
  if (match?.groups === undefined) {
    throw new RangeError(`Invalid ISO date (YYYY-MM-DD): "${isoDate}"`);
  }
  const year = Number(match.groups["year"]);
  const month = Number(match.groups["month"]);
  const day = Number(match.groups["day"]);

  if (cadence === "weekly") {
    return formatUtcMsToIsoDate(Date.UTC(year, month - 1, day + 7));
  }
  if (cadence === "biweekly") {
    return formatUtcMsToIsoDate(Date.UTC(year, month - 1, day + 14));
  }

  const monthsToAdd =
    cadence === "monthly" ? 1 : cadence === "quarterly" ? 3 : 12;
  const totalMonths = year * 12 + (month - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIndex = totalMonths % 12;
  const maxDayInTarget = new Date(
    Date.UTC(targetYear, targetMonthIndex + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, maxDayInTarget);

  return formatUtcMsToIsoDate(
    Date.UTC(targetYear, targetMonthIndex, clampedDay),
  );
}

type CadenceWindow = {
  readonly cadence: RecurringCadence;
  readonly minDays: number;
  readonly maxDays: number;
};

const CADENCE_WINDOWS: readonly CadenceWindow[] = [
  { cadence: "weekly", minDays: 6, maxDays: 8 },
  { cadence: "biweekly", minDays: 13, maxDays: 15 },
  { cadence: "monthly", minDays: 27, maxDays: 34 },
  { cadence: "quarterly", minDays: 85, maxDays: 97 },
  { cadence: "annual", minDays: 355, maxDays: 376 },
];

export function classifyCadenceFromIntervals(
  intervalsDays: readonly number[],
): {
  readonly cadence: RecurringCadence;
  readonly confidenceBps: number;
} | null {
  if (intervalsDays.length === 0) {
    return null;
  }

  const sorted = [...intervalsDays].toSorted((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;

  const matchedWindow = CADENCE_WINDOWS.find(
    (window) => median >= window.minDays && median <= window.maxDays,
  );
  if (matchedWindow === undefined) {
    return null;
  }

  let matchingIntervals = 0;
  for (const gap of intervalsDays) {
    if (gap >= matchedWindow.minDays && gap <= matchedWindow.maxDays) {
      matchingIntervals += 1;
    }
  }

  const confidenceBps = Math.round(
    (matchingIntervals / intervalsDays.length) * 10_000,
  );
  if (confidenceBps < 7000) {
    return null;
  }

  return { cadence: matchedWindow.cadence, confidenceBps };
}

function medianCents(values: readonly Cents[]): Cents {
  const sorted = [...values].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sorted[Math.floor(sorted.length / 2)] ?? 0n;
}

function normalizeMerchantKey(name: string): string {
  return name.trim().toLowerCase().replaceAll(/\s+/g, " ");
}

type MerchantGroup = {
  readonly normalized: string;
  readonly items: RecurringTransactionInput[];
};

function groupTransactionsByMerchant(
  transactions: readonly RecurringTransactionInput[],
): Map<string, MerchantGroup> {
  const groups = new Map<string, MerchantGroup>();
  for (const tx of transactions) {
    if (tx.isTransfer === true || tx.amountCents === 0n) {
      continue;
    }
    const normalized = normalizeMerchantKey(tx.merchantName);
    const direction = tx.amountCents < 0n ? "out" : "in";
    const key = `${normalized}::${direction}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(key, { normalized, items: [tx] });
    } else {
      existing.items.push(tx);
    }
  }
  return groups;
}

function computeDayIntervals(
  sorted: readonly RecurringTransactionInput[],
): number[] {
  const intervals: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (prev !== undefined && curr !== undefined) {
      const gap = diffDays(prev.date, curr.date);
      if (gap > 0) {
        intervals.push(gap);
      }
    }
  }
  return intervals;
}

function detectSeriesForGroup(
  group: MerchantGroup,
  minOccurrences: number,
): DetectedRecurringSeries | null {
  if (group.items.length < 2) {
    return null;
  }
  const sorted = [...group.items].toSorted((a, b) =>
    a.date.localeCompare(b.date),
  );
  const classified = classifyCadenceFromIntervals(computeDayIntervals(sorted));
  if (classified === null) {
    return null;
  }

  const requiredCount =
    classified.cadence === "annual"
      ? Math.min(2, minOccurrences)
      : minOccurrences;
  const last = sorted.at(-1);
  if (last === undefined || sorted.length < requiredCount) {
    return null;
  }

  return {
    merchantName: last.merchantName,
    normalizedMerchant: group.normalized,
    cadence: classified.cadence,
    expectedAmountCents: medianCents(sorted.map((item) => item.amountCents)),
    lastAmountCents: last.amountCents,
    lastSeenDate: last.date,
    nextDueDate: addCadenceToDate(last.date, classified.cadence),
    occurrenceCount: sorted.length,
    confidenceBps: classified.confidenceBps,
    dates: sorted.map((item) => item.date),
  };
}

export type DetectRecurringOptions = {
  readonly minOccurrences?: number;
};

/**
 * Detects recurring series by grouping transactions by normalized merchant and
 * direction (inflow vs outflow), then classifying interval cadences.
 */
export function detectRecurringSeries(
  transactions: readonly RecurringTransactionInput[],
  options: DetectRecurringOptions = {},
): DetectedRecurringSeries[] {
  const minOccurrences = options.minOccurrences ?? 3;
  const groups = groupTransactionsByMerchant(transactions);
  const detected: DetectedRecurringSeries[] = [];

  for (const group of groups.values()) {
    const series = detectSeriesForGroup(group, minOccurrences);
    if (series !== null) {
      detected.push(series);
    }
  }

  return detected.toSorted((a, b) =>
    a.nextDueDate.localeCompare(b.nextDueDate),
  );
}

export type DetectPriceChangesOptions = {
  readonly minDeltaCents?: Cents;
  readonly minDeltaBps?: number;
};

function detectPriceChangeForGroup(
  items: readonly RecurringTransactionInput[],
  minDeltaCents: Cents,
  minDeltaBps: number,
): PriceChangeEvent | null {
  if (items.length < 2) {
    return null;
  }
  const sorted = [...items].toSorted((a, b) => a.date.localeCompare(b.date));
  const latest = sorted.at(-1);
  if (latest === undefined) {
    return null;
  }

  const priorMagnitudes = sorted
    .slice(0, -1)
    .map((tx) => absCents(tx.amountCents));
  const previousCents = medianCents(priorMagnitudes);
  const currentCents = absCents(latest.amountCents);
  const deltaCents = currentCents - previousCents;
  const deltaBps = ratioBps(deltaCents, previousCents);

  if (
    absCents(deltaCents) < minDeltaCents ||
    Math.abs(deltaBps) < minDeltaBps
  ) {
    return null;
  }

  return {
    merchantName: latest.merchantName,
    previousCents,
    currentCents,
    deltaCents,
    deltaBps,
    direction: deltaCents > 0n ? "increase" : "decrease",
    effectiveDate: latest.date,
  };
}

/**
 * Detects recurring merchant price hikes (or drops) by comparing the most recent
 * charge magnitude against the median of prior occurrences.
 */
export function detectPriceChanges(
  transactions: readonly RecurringTransactionInput[],
  options: DetectPriceChangesOptions = {},
): PriceChangeEvent[] {
  const minDeltaCents = options.minDeltaCents ?? 50n;
  const minDeltaBps = options.minDeltaBps ?? 200; // 2.00%
  const groups = groupTransactionsByMerchant(transactions);
  const events: PriceChangeEvent[] = [];

  for (const group of groups.values()) {
    const event = detectPriceChangeForGroup(
      group.items,
      minDeltaCents,
      minDeltaBps,
    );
    if (event !== null) {
      events.push(event);
    }
  }

  return events.toSorted((a, b) => {
    if (b.deltaCents !== a.deltaCents) {
      return b.deltaCents > a.deltaCents ? 1 : -1;
    }
    return a.merchantName.localeCompare(b.merchantName);
  });
}
