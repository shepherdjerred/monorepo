/** Keeps one connection row per institution a source reaches. */

import type { SyncConnection as PrismaSyncConnection } from "#generated/prisma/client.ts";
import type {
  ConnectorDriftSignal,
  ConnectorSyncResult,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import type {
  FinancePrismaClient,
  FinancePrismaTx,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { SOURCES, type SourceId } from "./source-health.ts";

export type SourceFailure = {
  readonly kind: "needs_login" | "failing";
  readonly message: string;
};

type ConnectionState = Pick<PrismaSyncConnection, "status" | "lastError"> & {
  /** Left out when nothing new arrived, which keeps the last good time. */
  readonly lastSyncedAt?: Date;
};

async function saveConnection(
  tx: FinancePrismaTx,
  source: SourceId,
  institutionName: string | null,
  state: ConnectionState,
): Promise<string> {
  const externalId =
    institutionName === null ? source : `${source}:${institutionName}`;
  const existing = await tx.syncConnection.findFirst({ where: { externalId } });
  const saved =
    existing === null
      ? await tx.syncConnection.create({
          data: {
            provider: source,
            displayName: institutionName ?? SOURCES[source].label,
            institutionName,
            externalId,
            ...state,
          },
        })
      : await tx.syncConnection.update({
          where: { id: existing.id },
          data: state,
        });
  return saved.id;
}

/**
 * Stores the outcome of a sync that returned data and gives back each
 * institution's connection id. One institution can need a login while the
 * source itself works.
 */
export async function recordSync(
  tx: FinancePrismaTx,
  source: SourceId,
  result: ConnectorSyncResult,
  syncedAt: Date,
): Promise<ReadonlyMap<string, string>> {
  await tx.syncConnection.updateMany({
    where: { provider: source, status: { not: "archived" } },
    data: { status: "active", lastError: null },
  });
  const logins = result.driftSignals.filter(
    (signal) => signal.kind === "needs_auth",
  );
  const attributed = new Set<ConnectorDriftSignal>();
  const connectionIds = new Map<string, string>();
  const institutions = new Set(
    result.accounts.map((account) => account.institutionName),
  );
  for (const institution of institutions) {
    const login = logins.find(
      (signal) =>
        signal.institutionName === institution ||
        signal.message.toLowerCase().includes(institution.toLowerCase()),
    );
    if (login !== undefined) attributed.add(login);
    connectionIds.set(
      institution,
      await saveConnection(tx, source, institution, {
        status: login === undefined ? "active" : "disconnected",
        lastError: login?.message ?? null,
        ...(login === undefined ? { lastSyncedAt: syncedAt } : {}),
      }),
    );
  }
  // An institution without a login may report no accounts at all.
  for (const signal of logins) {
    if (attributed.has(signal)) continue;
    await saveConnection(tx, source, signal.institutionName ?? null, {
      status: "disconnected",
      lastError: signal.message,
    });
  }
  return connectionIds;
}

/** Stores a sync that returned nothing. Every institution behind it is down. */
export async function recordFailure(
  prisma: FinancePrismaClient,
  source: SourceId,
  failure: SourceFailure,
): Promise<void> {
  const state = {
    status: failure.kind === "needs_login" ? "disconnected" : "degraded",
    lastError: failure.message,
  } as const;
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.syncConnection.updateMany({
      where: { provider: source, status: { not: "archived" } },
      data: state,
    });
    if (count === 0) {
      await saveConnection(tx, source, null, state);
    }
  });
}

/** WalletFeed pushes rows, so receiving one is what proves it works. */
export function recordPush(
  tx: FinancePrismaTx,
  source: SourceId,
  receivedAt: Date,
): Promise<string> {
  return saveConnection(tx, source, null, {
    status: "active",
    lastError: null,
    lastSyncedAt: receivedAt,
  });
}
