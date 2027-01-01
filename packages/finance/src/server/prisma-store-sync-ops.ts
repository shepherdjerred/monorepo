import type {
  Account as PrismaAccount,
  BalanceSnapshot,
} from "#generated/prisma/client.ts";
import type {
  ConnectorSyncResult,
  NormalizedAccount,
  NormalizedTransaction,
} from "@shepherdjerred/finance/connectors/ports/types.ts";
import {
  isAssetAccountType,
  mapNormalizedAccountType,
} from "./enrichment-apply-helpers.ts";
import { followMerge } from "./ledger/account-links.ts";
import { saveHoldings } from "./investments/holdings.ts";
import { syncedLimit } from "./ledger/card-limits.ts";
import { markCardPayments } from "./ledger/card-payments.ts";
import { recordSync } from "./ledger/connections.ts";
import { ledgerDay } from "./ledger/date.ts";
import { ESTIMATED_SOURCE } from "./ledger/estimates.ts";
import {
  type IncomingTransaction,
  ingestTransactions,
} from "./ledger/ingest.ts";
import { NEW_ACCOUNT_REASON, type SourceId } from "./ledger/source-health.ts";
import { lockAccount, lockAccounts } from "./row-lock.ts";
import { asJsonRecord } from "./prisma-store-mappers.ts";
import {
  BATCH_TRANSACTION,
  type FinancePrismaClient,
  type FinancePrismaTx,
} from "./prisma-store-types.ts";

export type ConnectorIngestSummary = {
  readonly transactionsIngested: number;
  readonly balancesUpdated: number;
  readonly syncedAt: string;
};

type AccountSync = {
  readonly source: SourceId;
  readonly connectionId: string | null;
  readonly syncedAt: Date;
};

/** A source renames accounts, so a name only identifies an unlinked one. */
async function findSyncedAccount(
  tx: FinancePrismaTx,
  acc: NormalizedAccount,
): Promise<PrismaAccount | null> {
  const linked = await tx.account.findFirst({
    where: { externalId: acc.externalId },
  });
  if (linked !== null) return followMerge(tx, linked);
  const named = await tx.account.findFirst({ where: { name: acc.name } });
  return named?.externalId === null ? followMerge(tx, named) : null;
}

/**
 * A new account may be one the ledger already tracks under another source, so
 * it is stored but not counted until somebody places it.
 */
async function holdNewAccount(
  tx: FinancePrismaTx,
  acc: NormalizedAccount,
  sync: AccountSync,
): Promise<void> {
  await tx.account.create({
    data: {
      name: acc.name,
      type: mapNormalizedAccountType(acc.type),
      isAsset: isAssetAccountType(acc.type),
      status: "excluded",
      statusReason: NEW_ACCOUNT_REASON,
      balanceCents: BigInt(acc.balance.currentCents),
      ...syncedLimit(acc.balance, ledgerDay(new Date(acc.balance.asOf))),
      externalId: acc.externalId,
      connectionId: sync.connectionId,
      institutionName: acc.institutionName,
      mask: acc.mask ?? null,
      lastSyncedAt: new Date(acc.balance.asOf),
      externalRefs: { connector: sync.source, adapterKey: acc.adapterKey },
    },
  });
}

type Known = Pick<BalanceSnapshot, "asOfDate" | "source" | "createdAt">;

/** Whether a balance is from after what the source read. */
function isNewer(known: Known, readAt: Date): boolean {
  const day = ledgerDay(readAt).getTime();
  return (
    known.asOfDate.getTime() > day ||
    // On one day, only when a person typed theirs says which came last.
    (known.asOfDate.getTime() === day &&
      known.source === "manual" &&
      known.createdAt.getTime() >= readAt.getTime())
  );
}

/**
 * A disconnected bank keeps returning its last balance. That must not replace
 * what somebody typed in since.
 */
async function newerBalance(
  tx: FinancePrismaTx,
  accountId: string,
  readAt: Date,
): Promise<Known | undefined> {
  const snapshots = await tx.balanceSnapshot.findMany({
    where: { accountId },
    orderBy: { asOfDate: "desc" },
  });
  const known = snapshots.filter((row) => row.source !== ESTIMATED_SOURCE);
  return known.find((row) => isNewer(row, readAt));
}

async function syncAccount(
  tx: FinancePrismaTx,
  acc: NormalizedAccount,
  sync: AccountSync,
): Promise<string | null> {
  const found = await findSyncedAccount(tx, acc);
  if (found === null) {
    await holdNewAccount(tx, acc, sync);
    return null;
  }
  const existing = await lockAccount(tx, found.id);
  if (existing === null) throw new Error(`Account is missing: ${found.id}`);
  if (existing.status === "excluded") return null;

  const prismaType = mapNormalizedAccountType(acc.type);
  const keepExistingType = existing.type !== "other" && prismaType === "other";
  const balanceCents = BigInt(acc.balance.currentCents);
  // The source's own reading time, not ours.
  const readAt = new Date(acc.balance.asOf);
  const asOfDate = ledgerDay(readAt);
  const newer = await newerBalance(tx, existing.id, readAt);
  const { availableCents, ...limit } = syncedLimit(acc.balance, asOfDate);
  const isLimitOld =
    existing.creditLimitAsOf !== null && existing.creditLimitAsOf > asOfDate;
  await tx.account.update({
    where: { id: existing.id },
    data: {
      type: keepExistingType ? existing.type : prismaType,
      isAsset: keepExistingType
        ? existing.isAsset
        : isAssetAccountType(acc.type),
      ...(newer === undefined ? { balanceCents, availableCents } : {}),
      ...(isLimitOld ? {} : limit),
      ...(existing.externalId === null ? { externalId: acc.externalId } : {}),
      connectionId: sync.connectionId,
      institutionName: acc.institutionName,
      mask: acc.mask ?? null,
      lastSyncedAt: readAt,
    },
  });
  // The day itself is history worth keeping, unless a person typed that day's.
  if (newer?.asOfDate.getTime() === asOfDate.getTime()) return existing.id;
  await tx.balanceSnapshot.upsert({
    where: { accountId_asOfDate: { accountId: existing.id, asOfDate } },
    update: {
      balanceCents,
      availableCents,
      source: sync.source,
      createdAt: sync.syncedAt,
    },
    create: {
      accountId: existing.id,
      asOfDate,
      balanceCents,
      availableCents,
      source: sync.source,
    },
  });
  return existing.id;
}

/** Nothing for an account that is not counted. */
function toIncoming(
  source: SourceId,
  item: NormalizedTransaction,
  accountIds: ReadonlyMap<string, string | null>,
): IncomingTransaction[] {
  const accountId = accountIds.get(item.accountExternalId);
  if (accountId === undefined) {
    throw new Error(
      `${source} sent a transaction for an account it did not list`,
    );
  }
  if (accountId === null) return [];
  return [
    {
      source,
      sourceId: item.externalId,
      accountId,
      date: item.postedDate,
      purchaseDate: item.authorizedDate,
      amountCents: BigInt(item.amountCents),
      merchantName: item.merchantName,
      originalStatement: item.statementDescription,
      category: item.category,
      pending: item.pending,
      dedupHash: item.dedupHash,
      refs: {
        source,
        adapterKey: item.adapterKey,
        ...(item.rawHint === undefined ? {} : { activityType: item.rawHint }),
      },
    },
  ];
}

export async function ingestConnectorSyncResultOp(
  prisma: FinancePrismaClient,
  source: SourceId,
  result: ConnectorSyncResult,
  now: Date,
): Promise<ConnectorIngestSummary> {
  const syncedAt = new Date(result.syncedAt);

  const summary = await prisma.$transaction(async (tx) => {
    const connectionIds = await recordSync(tx, source, result, syncedAt);
    const found = await Promise.all(
      result.accounts.map((acc) => findSyncedAccount(tx, acc)),
    );
    await lockAccounts(
      tx,
      found.flatMap((account) => (account === null ? [] : [account.id])),
    );
    const accountIds = new Map<string, string | null>();
    for (const acc of result.accounts) {
      const connectionId = connectionIds.get(acc.institutionName) ?? null;
      accountIds.set(
        acc.externalId,
        await syncAccount(tx, acc, { source, connectionId, syncedAt }),
      );
    }
    if (result.holdings !== undefined) {
      const holdings = Map.groupBy(result.holdings, (h) => h.accountExternalId);
      for (const account of result.accounts) {
        const id = accountIds.get(account.externalId);
        if (id != null)
          await saveHoldings(
            tx,
            id,
            account,
            holdings.get(account.externalId) ?? [],
          );
      }
    }
    const outcomes = await ingestTransactions(
      tx,
      result.transactions.flatMap((item) =>
        toIncoming(source, item, accountIds),
      ),
    );
    return {
      transactionsIngested: outcomes.filter((row) => row.created).length,
      balancesUpdated: new Set(
        [...accountIds.values()].filter((id) => id !== null),
      ).size,
      syncedAt: syncedAt.toISOString(),
    };
  }, BATCH_TRANSACTION);
  // By itself, because it locks purchases of every account.
  await prisma.$transaction(
    (tx) => markCardPayments(tx, ledgerDay(now)),
    BATCH_TRANSACTION,
  );
  return summary;
}

export async function getMailboxCursorOp(
  prisma: FinancePrismaClient,
): Promise<number> {
  const latest = await prisma.auditEvent.findFirst({
    where: { entityType: "mailbox_cursor", entityId: "default" },
    orderBy: { createdAt: "desc" },
  });
  const raw = asJsonRecord(latest?.after)["cursor"];
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 0;
}

export async function setMailboxCursorOp(
  prisma: FinancePrismaClient,
  cursor: number,
  now: Date,
): Promise<number> {
  const current = await getMailboxCursorOp(prisma);
  const next = Math.max(current, Math.max(0, Math.trunc(cursor)));
  await prisma.auditEvent.create({
    data: {
      actor: "mailbox",
      action: "mailbox.cursor_advance",
      entityType: "mailbox_cursor",
      entityId: "default",
      before: { cursor: current },
      after: { cursor: next, updatedAt: now.toISOString() },
    },
  });
  return next;
}
