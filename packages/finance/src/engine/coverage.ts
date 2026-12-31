/**
 * Which months the ledger can speak for. History arrives account by account,
 * so early months can hold a few accounts' spending and look cheap.
 */

/**
 * - `missing`: nothing was recorded. It is unknown, not zero.
 * - `partial`: most accounts had not started yet.
 * - `complete`: safe to compare and average.
 * - `current`: still going on.
 */
export type MonthCoverage = "missing" | "partial" | "complete" | "current";

export type LedgerCoverage = {
  /** Accounts that ever earned or spent. */
  readonly accounts: number;
  /** Of those, how many had started before `completeFrom`. */
  readonly startedBefore: number;
  /** The first complete month, or null when there is none yet. */
  readonly completeFrom: string | null; // YYYY-MM
  readonly of: (month: string) => MonthCoverage;
};

/** An account that starts this early in a month has seen most of it. */
const FIRST_DAYS = 7;

/**
 * History is complete from the first month in which most accounts had started
 * by the end of its first week. Most, not all: a card opened later is new, not
 * a hole in the years before it.
 */
export function ledgerCoverage(
  rows: readonly { readonly accountId: string; readonly date: string }[],
  months: readonly string[],
): LedgerCoverage {
  const currentMonth = months.at(-1);
  const starts = new Map<string, string>();
  const recorded = new Set<string>();
  for (const { accountId, date } of rows) {
    recorded.add(date.slice(0, 7));
    const start = starts.get(accountId);
    if (start === undefined || date < start) starts.set(accountId, date);
  }
  const startedBy = (day: string) =>
    [...starts.values()].filter((start) => start <= day).length;
  const completeFrom =
    months.find(
      (month) =>
        startedBy(`${month}-${String(FIRST_DAYS).padStart(2, "0")}`) * 2 >
        starts.size,
    ) ?? null;
  return {
    accounts: starts.size,
    startedBefore:
      completeFrom === null ? starts.size : startedBy(`${completeFrom}-00`),
    completeFrom,
    of(month) {
      if (month === currentMonth) return "current";
      if (!recorded.has(month)) return "missing";
      return completeFrom === null || month < completeFrom
        ? "partial"
        : "complete";
    },
  };
}
