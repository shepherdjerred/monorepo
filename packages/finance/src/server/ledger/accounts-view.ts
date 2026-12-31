/** What the Accounts page shows: each balance, how fresh it is, and why. */

import type {
  Account as PrismaAccount,
  AccountStatus,
  AccountType as PrismaAccountType,
} from "#generated/prisma/client.ts";
import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import {
  netWorthPoint,
  signedBalanceCents,
} from "@shepherdjerred/finance/engine/net-worth.ts";
import {
  centsToDollars,
  formatFullDate,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaClient,
  PrismaAccountWithConnection,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { mergedIntoId } from "./account-links.ts";
import {
  type BalanceHistory,
  type ClosingSnapshot,
  loadBalanceHistory,
} from "./balances.ts";
import {
  type CardTotals,
  type CardView,
  toCardTotals,
  toCardView,
} from "./card-limits.ts";
import { ledgerDay } from "./date.ts";
import { ESTIMATED_SOURCE } from "./estimates.ts";
import { LIVE_BALANCE_DAYS, NEW_ACCOUNT_REASON } from "./source-health.ts";

export type AccountGroupId =
  | "cash"
  | "investments"
  | "property"
  | "cards"
  | "loans"
  | "other";

const GROUP_OF: Readonly<Record<PrismaAccountType, AccountGroupId>> = {
  checking: "cash",
  savings: "cash",
  cash: "cash",
  investment: "investments",
  retirement: "investments",
  real_estate: "property",
  vehicle: "property",
  credit_card: "cards",
  loan: "loans",
  other: "other",
};
const GROUP_ORDER: readonly AccountGroupId[] = [
  "cash",
  "cards",
  "investments",
  "property",
  "loans",
  "other",
];

/**
 * - `synced`: a connection read it.
 * - `estimated`: the last known balance plus every transaction since.
 * - `entered`: a person typed it in.
 * - `imported`: it came with the old history and nothing has updated it.
 * - `unknown`: no balance was ever recorded.
 */
export type BalanceOrigin =
  | "synced"
  | "estimated"
  | "entered"
  | "imported"
  | "unknown";

export type AccountView = {
  readonly id: string;
  readonly name: string;
  readonly institution: string | null;
  readonly mask: string | null;
  readonly group: AccountGroupId;
  /** Signed dollars; money owed is negative. */
  readonly balance: number;
  readonly origin: BalanceOrigin;
  /** The day the balance was true. */
  readonly asOf: string | null;
  /** The connection should have refreshed it by now, or cannot. */
  readonly isOld: boolean;
  /** Null for anything but a credit card. */
  readonly card: CardView | null;
};

export type UncountedAccount = {
  readonly id: string;
  readonly name: string;
  readonly status: "closed" | "excluded";
  readonly reason: string | null;
  readonly balance: number;
  /** A source reported it and nobody has said whether it counts. */
  readonly isNew: boolean;
};

export type AccountsOverview = {
  readonly today: string;
  readonly netWorth: number;
  readonly owned: number;
  readonly owed: number;
  readonly count: number;
  readonly groups: readonly {
    readonly id: AccountGroupId;
    readonly total: number;
    readonly accounts: readonly AccountView[];
  }[];
  /** Null without a card. */
  readonly cards: CardTotals | null;
  readonly uncounted: readonly UncountedAccount[];
};

export type AccountDetail = AccountView & {
  readonly status: AccountStatus;
  /** Why it was closed, left out or counted again. */
  readonly statusReason: string | null;
  /** Its transactions now live in this account, so it cannot count too. */
  readonly mergedInto: { readonly id: string; readonly name: string } | null;
  /** Month-end balances, oldest first. */
  readonly history: readonly {
    readonly month: string;
    readonly balance: number;
  }[];
};

export type AccountReports = {
  readonly overview: () => Promise<AccountsOverview>;
  readonly get: (id: string) => Promise<AccountDetail | null>;
};

const DAY_MS = 86_400_000;

function describeBalance(
  row: PrismaAccountWithConnection,
  latest: ClosingSnapshot | undefined,
  now: Date,
): Pick<AccountView, "origin" | "asOf" | "isOld"> {
  const asOf = latest === undefined ? null : formatFullDate(latest.asOfDate);
  if (latest === undefined && row.lastSyncedAt === null) {
    return { origin: "unknown", asOf, isOld: false };
  }
  if (latest?.source === "manual") {
    return { origin: "entered", asOf, isOld: false };
  }
  if (latest?.source === ESTIMATED_SOURCE) {
    return { origin: "estimated", asOf, isOld: false };
  }
  if (row.lastSyncedAt === null)
    return { origin: "imported", asOf, isOld: true };
  return {
    origin: "synced",
    asOf: formatFullDate(ledgerDay(row.lastSyncedAt)),
    isOld:
      row.connection?.status !== "active" ||
      now.getTime() - row.lastSyncedAt.getTime() > LIVE_BALANCE_DAYS * DAY_MS,
  };
}

function toView(
  row: PrismaAccountWithConnection,
  latest: ClosingSnapshot | undefined,
  now: Date,
): AccountView {
  const described = describeBalance(row, latest, now);
  return {
    id: row.id,
    name: row.name,
    institution: row.institutionName,
    mask: row.mask,
    group: GROUP_OF[row.type],
    balance: centsToDollars(signedBalanceCents(row, row.balanceCents)),
    ...described,
    card:
      row.type === "credit_card"
        ? toCardView(row, described.origin === "synced")
        : null,
  };
}

function latestSnapshots(
  history: BalanceHistory,
): ReadonlyMap<string, ClosingSnapshot> {
  const latest = new Map<string, ClosingSnapshot>();
  for (const snapshot of history.snapshots) {
    const kept = latest.get(snapshot.accountId);
    if (kept === undefined || snapshot.asOfDate > kept.asOfDate) {
      latest.set(snapshot.accountId, snapshot);
    }
  }
  return latest;
}

function toUncounted(row: PrismaAccount): readonly UncountedAccount[] {
  if (row.status === "active") return [];
  return [
    {
      id: row.id,
      name: row.name,
      status: row.status,
      reason: row.statusReason,
      balance: centsToDollars(signedBalanceCents(row, row.balanceCents)),
      isNew: row.statusReason === NEW_ACCOUNT_REASON,
    },
  ];
}

export function createAccountReports(
  prisma: FinancePrismaClient,
  clock: () => Date,
): AccountReports {
  return {
    async overview() {
      const now = clock();
      const today = ledgerDay(now);
      const history = await loadBalanceHistory(prisma, today);
      const current = history.months.at(-1);
      if (current === undefined) throw new Error("Net worth series is empty");
      const point = netWorthPoint(current);
      const latest = latestSnapshots(history);
      const active = history.accounts.filter((row) => row.status === "active");
      const cards = active.filter((row) => row.type === "credit_card");
      return {
        today: formatFullDate(today),
        netWorth: centsToDollars(point.netWorthCents),
        owned: centsToDollars(point.assetsCents),
        owed: centsToDollars(point.debtCents),
        count: active.length,
        groups: GROUP_ORDER.flatMap((id) => {
          const rows = active.filter((row) => GROUP_OF[row.type] === id);
          if (rows.length === 0) return [];
          return [
            {
              id,
              total: centsToDollars(
                sumCents(
                  rows.map((row) => signedBalanceCents(row, row.balanceCents)),
                ),
              ),
              accounts: rows.map((row) => toView(row, latest.get(row.id), now)),
            },
          ];
        }),
        cards: cards.length === 0 ? null : toCardTotals(cards),
        uncounted: history.accounts.flatMap((row) => toUncounted(row)),
      };
    },

    async get(id) {
      const now = clock();
      const history = await loadBalanceHistory(prisma, ledgerDay(now));
      const row = history.accounts.find((account) => account.id === id);
      if (row === undefined) return null;
      const mergedId = mergedIntoId(row);
      const merged = history.accounts.find((item) => item.id === mergedId);
      return {
        ...toView(row, latestSnapshots(history).get(id), now),
        status: row.status,
        statusReason: row.statusReason,
        mergedInto:
          merged === undefined ? null : { id: merged.id, name: merged.name },
        history: history.months.flatMap(({ month, balances }) => {
          const balance = balances.get(id);
          return balance === undefined
            ? []
            : [{ month, balance: centsToDollars(balance) }];
        }),
      };
    },
  };
}
