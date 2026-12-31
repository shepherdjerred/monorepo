/**
 * Decides, sale by sale, whether the shares were already in net worth. If they
 * were, some counted investment account fell when they were sold, and the sale
 * only changed their form. If nothing fell, the money is new to the total.
 */

import type { BridgeAccount, BridgeRow } from "./bridge-input.ts";
import { absCents, type Cents, sumCents } from "./money.ts";

/** A balance read during the month, between its two ends. */
export type BalanceReading = {
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly balanceCents: Cents;
};

/** Money from a sale reaching a bank. */
export type SaleMoney = {
  readonly row: BridgeRow;
  /** The same money leaving an investment account, when that was reported. */
  readonly twin: BridgeRow | null;
};

export type PlacedSale = {
  readonly row: BridgeRow;
  /** The counted account the shares were in, or null when there was none. */
  readonly accountId: string | null;
};

/** Shares sell, settle and reach the bank over a few days. */
const DAYS_BEFORE = 5;
const DAYS_AFTER = 2;

const MONTH_START = "0000-00-00";
const MONTH_END = "9999-99-99";

type Reading = Omit<BalanceReading, "accountId">;
type Window = {
  readonly after: string;
  readonly through: string;
  readonly changeCents: Cents;
};

function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The shortest stretch of known balances that has the whole sale in it. */
function windowAround(
  readings: readonly Reading[],
  { row, twin }: SaleMoney,
): Window {
  const lastDay = twin !== null && twin.date > row.date ? twin.date : row.date;
  const before = readings.findLast(
    ({ date }) => date <= shiftDay(row.date, -DAYS_BEFORE),
  );
  const after = readings.find(
    ({ date }) => date >= shiftDay(lastDay, DAYS_AFTER),
  );
  if (before === undefined || after === undefined) {
    throw new Error("The month's own ends always surround a sale");
  }
  return {
    after: before.date,
    through: after.date,
    changeCents: after.balanceCents - before.balanceCents,
  };
}

export function placeSales(input: {
  readonly sales: readonly SaleMoney[];
  readonly accounts: readonly BridgeAccount[];
  readonly readings: readonly BalanceReading[];
  readonly rowsOf: (accountId: string) => readonly BridgeRow[];
}): readonly PlacedSale[] {
  const twins = new Set(input.sales.map((sale) => sale.twin));
  const readings = new Map<string, readonly Reading[]>();
  for (const { id, group, startCents, endCents } of input.accounts) {
    // Shares nobody counted when the month began were not in its total.
    if (group !== "investment" || startCents === null) continue;
    readings.set(id, [
      { date: MONTH_START, balanceCents: startCents },
      ...input.readings
        .filter((reading) => reading.accountId === id)
        .toSorted((a, b) => a.date.localeCompare(b.date)),
      { date: MONTH_END, balanceCents: endCents ?? 0n },
    ]);
  }

  const placed: PlacedSale[] = [];
  /** The account's change that neither rows nor earlier sales explain. */
  const unexplained = (accountId: string, window: Window): Cents => {
    const inWindow = ({ date }: BridgeRow) =>
      date > window.after && date <= window.through;
    const recorded = input
      .rowsOf(accountId)
      .filter(
        (row) =>
          inWindow(row) &&
          !twins.has(row) &&
          (row.isMove || row.flow === "income" || row.flow === "spending"),
      );
    const sold = placed.filter(
      (sale) => sale.accountId === accountId && inWindow(sale.row),
    );
    return (
      window.changeCents -
      sumCents(recorded.map((row) => row.amountCents)) +
      sumCents(sold.map((sale) => sale.row.amountCents))
    );
  };

  /**
   * The account whose change makes more sense with the sale than without it:
   * what is left for the market to have done must get smaller. A brokerage
   * that reports the money leaving names the account, but its balance must
   * still have fallen; if not, the shares were new or it is out of date.
   */
  const sourceOf = (sale: SaleMoney): string | null => {
    let best: string | null = null;
    let bestGain = 0n;
    for (const [accountId, known] of readings) {
      if (sale.twin !== null && sale.twin.accountId !== accountId) continue;
      const left = unexplained(accountId, windowAround(known, sale));
      const gain = absCents(left) - absCents(left + sale.row.amountCents);
      if (gain > bestGain) [best, bestGain] = [accountId, gain];
    }
    return best;
  };

  // The surest first: named by the brokerage, then the largest.
  const ordered = input.sales.toSorted(
    (a, b) =>
      Number(a.twin === null) - Number(b.twin === null) ||
      Number(absCents(b.row.amountCents) - absCents(a.row.amountCents)) ||
      a.row.date.localeCompare(b.row.date),
  );
  for (const sale of ordered) {
    placed.push({ row: sale.row, accountId: sourceOf(sale) });
  }
  return placed;
}

/** Sale money that came out of these accounts. */
export function soldFrom(
  sales: readonly PlacedSale[],
  accounts: readonly BridgeAccount[],
): Cents {
  const ids = new Set<string | null>(accounts.map((account) => account.id));
  return sumCents(
    sales
      .filter((sale) => ids.has(sale.accountId))
      .map((sale) => sale.row.amountCents),
  );
}
