/**
 * The one net worth calculation. Every figure the app shows (headline, chart,
 * account totals) comes from this series, so they cannot disagree.
 */

import type { Cents } from "./money.ts";
import { monthsBetween } from "./months.ts";

/**
 * - `active`: counts now, and its last known balance carries forward.
 * - `closed`: counts in the months it reported a balance, never now.
 * - `excluded`: never counts (a duplicate, or somebody else's money).
 */
export type AccountStatus = "active" | "closed" | "excluded";

export type NetWorthAccount = {
  readonly id: string;
  readonly status: AccountStatus;
  readonly isAsset: boolean;
  readonly currentBalanceCents: Cents;
};

export type NetWorthSnapshot = {
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly balanceCents: Cents;
};

export type NetWorthPoint = {
  readonly month: string; // YYYY-MM
  readonly assetsCents: Cents;
  readonly debtCents: Cents; // positive amount owed
  readonly netWorthCents: Cents;
};

/** Some sources report money owed as a positive number. */
export function signedBalanceCents(
  account: Pick<NetWorthAccount, "isAsset">,
  balanceCents: Cents,
): Cents {
  return !account.isAsset && balanceCents > 0n ? -balanceCents : balanceCents;
}

function closingBalancesByAccount(
  snapshots: readonly NetWorthSnapshot[],
): Map<string, Map<string, NetWorthSnapshot>> {
  const byAccount = new Map<string, Map<string, NetWorthSnapshot>>();
  for (const snapshot of snapshots) {
    const month = snapshot.date.slice(0, 7);
    const months =
      byAccount.get(snapshot.accountId) ?? new Map<string, NetWorthSnapshot>();
    const existing = months.get(month);
    if (existing === undefined || snapshot.date >= existing.date) {
      months.set(month, snapshot);
    }
    byAccount.set(snapshot.accountId, months);
  }
  return byAccount;
}

function balanceInMonth(
  account: NetWorthAccount,
  known: {
    readonly isCurrentMonth: boolean;
    readonly closing: Cents | undefined;
    readonly carried: Cents | undefined;
  },
): Cents | undefined {
  if (account.status !== "active") {
    return known.isCurrentMonth ? undefined : known.closing;
  }
  return known.isCurrentMonth ? account.currentBalanceCents : known.carried;
}

export type MonthlyBalances = {
  readonly month: string; // YYYY-MM
  /** Signed, so money owed is negative. An account that did not count is absent. */
  readonly balances: ReadonlyMap<string, Cents>;
};

type NetWorthInput = {
  readonly accounts: readonly NetWorthAccount[];
  readonly snapshots: readonly NetWorthSnapshot[];
  readonly currentMonth: string;
};

/**
 * Month-end balances from the first snapshot through `currentMonth`. The last
 * month always uses current balances of active accounts.
 */
export function monthlyBalances(
  input: NetWorthInput,
): readonly MonthlyBalances[] {
  const { currentMonth } = input;
  const accounts = input.accounts.filter((a) => a.status !== "excluded");
  const included = new Set(accounts.map((a) => a.id));
  const snapshots = input.snapshots.filter(
    (s) => included.has(s.accountId) && s.date.slice(0, 7) <= currentMonth,
  );
  const closings = closingBalancesByAccount(snapshots);

  let firstMonth = currentMonth;
  for (const snapshot of snapshots) {
    const month = snapshot.date.slice(0, 7);
    if (month < firstMonth) firstMonth = month;
  }

  const carried = new Map<string, Cents>();
  return monthsBetween(firstMonth, currentMonth).map((month) => {
    const balances = new Map<string, Cents>();
    for (const account of accounts) {
      const closing = closings.get(account.id)?.get(month)?.balanceCents;
      if (closing !== undefined) carried.set(account.id, closing);
      const balance = balanceInMonth(account, {
        isCurrentMonth: month === currentMonth,
        closing,
        carried: carried.get(account.id),
      });
      if (balance !== undefined) {
        balances.set(account.id, signedBalanceCents(account, balance));
      }
    }
    return { month, balances };
  });
}

export function netWorthPoint(row: MonthlyBalances): NetWorthPoint {
  let assetsCents = 0n;
  let debtCents = 0n;
  for (const signed of row.balances.values()) {
    if (signed >= 0n) assetsCents += signed;
    else debtCents += -signed;
  }
  return {
    month: row.month,
    assetsCents,
    debtCents,
    netWorthCents: assetsCents - debtCents,
  };
}

export function netWorthSeries(input: NetWorthInput): readonly NetWorthPoint[] {
  return monthlyBalances(input).map((row) => netWorthPoint(row));
}
