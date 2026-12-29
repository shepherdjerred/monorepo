/**
 * Monarch account inference helpers: classifies account types from names and
 * infers active vs. archived status from recent transaction/balance activity.
 */

import type { Cents } from "@shepherdjerred/finance/engine/money.ts";
import { diffDays } from "@shepherdjerred/finance/engine/recurring.ts";
import {
  type InferredAccountType,
  inferAccountTypeFromName,
} from "./csv-parser.ts";

export type InferredMonarchAccount = {
  readonly name: string;
  readonly type: InferredAccountType;
  readonly isAsset: boolean;
  readonly isArchived: boolean;
  readonly latestBalanceCents: Cents;
  readonly lastActivityDate: string | null;
  readonly transactionCount: number;
  readonly balanceSnapshotCount: number;
};

export type InferAccountsOptions = {
  readonly asOfDate?: string; // YYYY-MM-DD; defaults to latest date seen in data
  readonly archiveThresholdDays?: number; // default 180 days
};

export type AccountActivityTransaction = {
  readonly accountName: string;
  readonly date: string;
};

export type AccountActivityBalance = {
  readonly accountName: string;
  readonly date: string;
  readonly balanceCents: Cents;
};

/**
 * Infers Monarch accounts from parsed transactions and balance snapshots,
 * automatically marking accounts with no activity within `archiveThresholdDays`
 * as `isArchived: true`.
 */
export function inferMonarchAccounts(
  transactions: readonly AccountActivityTransaction[],
  balances: readonly AccountActivityBalance[],
  options: InferAccountsOptions = {},
): InferredMonarchAccount[] {
  const archiveThresholdDays = options.archiveThresholdDays ?? 180;

  type Acc = {
    lastActivityDate: string | null;
    latestBalanceDate: string | null;
    latestBalanceCents: Cents;
    transactionCount: number;
    balanceSnapshotCount: number;
  };
  const map = new Map<string, Acc>();

  const getOrCreate = (name: string): Acc => {
    const existing = map.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const created: Acc = {
      lastActivityDate: null,
      latestBalanceDate: null,
      latestBalanceCents: 0n,
      transactionCount: 0,
      balanceSnapshotCount: 0,
    };
    map.set(name, created);
    return created;
  };

  let globalLatestDate: string | null = null;
  const trackGlobal = (date: string): void => {
    if (globalLatestDate === null || date > globalLatestDate) {
      globalLatestDate = date;
    }
  };

  for (const tx of transactions) {
    const acc = getOrCreate(tx.accountName);
    acc.transactionCount += 1;
    if (acc.lastActivityDate === null || tx.date > acc.lastActivityDate) {
      acc.lastActivityDate = tx.date;
    }
    trackGlobal(tx.date);
  }

  for (const bal of balances) {
    const acc = getOrCreate(bal.accountName);
    acc.balanceSnapshotCount += 1;
    if (acc.latestBalanceDate === null || bal.date >= acc.latestBalanceDate) {
      acc.latestBalanceDate = bal.date;
      acc.latestBalanceCents = bal.balanceCents;
    }
    if (acc.lastActivityDate === null || bal.date > acc.lastActivityDate) {
      acc.lastActivityDate = bal.date;
    }
    trackGlobal(bal.date);
  }

  const referenceDate = options.asOfDate ?? globalLatestDate;
  const accounts: InferredMonarchAccount[] = [];

  for (const [name, acc] of map) {
    const { type, isAsset } = inferAccountTypeFromName(name);
    const isArchived =
      referenceDate !== null &&
      acc.lastActivityDate !== null &&
      diffDays(acc.lastActivityDate, referenceDate) > archiveThresholdDays;

    accounts.push({
      name,
      type,
      isAsset,
      isArchived,
      latestBalanceCents: acc.latestBalanceCents,
      lastActivityDate: acc.lastActivityDate,
      transactionCount: acc.transactionCount,
      balanceSnapshotCount: acc.balanceSnapshotCount,
    });
  }

  return accounts.toSorted((a, b) => a.name.localeCompare(b.name));
}
