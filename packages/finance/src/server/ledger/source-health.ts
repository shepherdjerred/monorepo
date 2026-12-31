/** Says plainly whether each source is working. Unknown never reads as healthy. */

import type { FinancePrismaClient } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import type {
  SourceHealth,
  SourceStatus,
} from "@shepherdjerred/finance/server/types.ts";

const DAY_MS = 86_400_000;

type SourceSpec = {
  readonly label: string;
  /** Longest gap between successful runs before the source counts as stale. */
  readonly quietDays: number;
};

export const SOURCES = {
  simplefin: { label: "SimpleFIN", quietDays: 2 },
  snaptrade: { label: "SnapTrade", quietDays: 2 },
  walletfeed: { label: "WalletFeed", quietDays: 7 },
} as const satisfies Record<string, SourceSpec>;

export type SourceId = keyof typeof SOURCES;
export const SOURCE_IDS = ["simplefin", "snaptrade", "walletfeed"] as const;

/** A long weekend passes without a market or bank update. */
export const LIVE_BALANCE_DAYS = 4;

/** Marks an account a source reported that nobody has placed yet. */
export const NEW_ACCOUNT_REASON =
  "New account, not counted yet: merge it into an existing account or set it active";

export type SourceConnection = {
  readonly id: string;
  readonly provider: string;
  readonly displayName: string;
  readonly status: "active" | "degraded" | "disconnected" | "archived";
  readonly lastSyncedAt: Date | null;
  readonly lastError: string | null;
  readonly accounts: readonly {
    readonly name: string;
    readonly status: "active" | "closed" | "excluded";
    readonly statusReason: string | null;
    readonly lastSyncedAt: Date | null;
  }[];
};

function isOlderThan(date: Date | null, days: number, now: Date): boolean {
  return date === null || now.getTime() - date.getTime() > days * DAY_MS;
}

function assess(
  connection: SourceConnection,
  id: SourceId,
  now: Date,
): { readonly status: SourceStatus; readonly detail: string | null } {
  if (connection.status === "disconnected") {
    return { status: "needs_login", detail: connection.lastError };
  }
  if (connection.status === "degraded") {
    return { status: "failing", detail: connection.lastError };
  }
  if (isOlderThan(connection.lastSyncedAt, SOURCES[id].quietDays, now)) {
    return { status: "stale", detail: "Nothing received recently" };
  }
  const old =
    id === "walletfeed"
      ? []
      : connection.accounts.filter(
          (account) =>
            account.status === "active" &&
            isOlderThan(account.lastSyncedAt, LIVE_BALANCE_DAYS, now),
        );
  if (old.length > 0) {
    return {
      status: "stale",
      detail: `Old balance: ${old.map((account) => account.name).join(", ")}`,
    };
  }
  const unplaced = connection.accounts.filter(
    (account) => account.statusReason === NEW_ACCOUNT_REASON,
  );
  return {
    status: "connected",
    detail:
      unplaced.length === 0
        ? null
        : `Not counted yet: ${unplaced.map((account) => account.name).join(", ")}`,
  };
}

function isRelevant(connection: SourceConnection): boolean {
  return (
    connection.status !== "active" ||
    connection.accounts.some(
      (account) =>
        account.status === "active" ||
        account.statusReason === NEW_ACCOUNT_REASON,
    )
  );
}

export function sourceHealth(input: {
  readonly connections: readonly SourceConnection[];
  readonly configured: readonly SourceId[];
  readonly now: Date;
}): readonly SourceHealth[] {
  return SOURCE_IDS.flatMap((id): SourceHealth[] => {
    const { label } = SOURCES[id];
    const summary = { id, provider: id, name: label, accounts: [] };
    if (!input.configured.includes(id)) {
      return [
        {
          ...summary,
          status: "not_configured",
          detail: "No credentials",
          lastSuccessAt: null,
        },
      ];
    }
    const own = input.connections.filter(
      (connection) =>
        connection.provider === id &&
        connection.status !== "archived" &&
        isRelevant(connection),
    );
    if (own.length === 0) {
      return [
        {
          ...summary,
          status: "stale",
          detail: "Nothing received yet",
          lastSuccessAt: null,
        },
      ];
    }
    return own.map((connection) => ({
      id: connection.id,
      provider: id,
      name: connection.displayName,
      ...assess(connection, id, input.now),
      lastSuccessAt: connection.lastSyncedAt?.toISOString() ?? null,
      accounts: connection.accounts
        .filter((account) => account.status === "active")
        .map((account) => account.name),
    }));
  });
}

export async function querySources(
  prisma: FinancePrismaClient,
  configured: readonly SourceId[],
  now: Date,
): Promise<readonly SourceHealth[]> {
  const connections = await prisma.syncConnection.findMany({
    include: { accounts: true },
    orderBy: { provider: "asc" },
  });
  return sourceHealth({
    connections: connections.map((row) => ({
      ...row,
      accounts: row.accounts ?? [],
    })),
    configured,
    now,
  });
}
