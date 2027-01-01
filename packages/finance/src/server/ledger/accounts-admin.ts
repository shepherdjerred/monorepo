/** Corrections an operator makes to accounts. Each one is audited. */

import type {
  Account as PrismaAccount,
  AccountStatus,
  AccountType,
} from "#generated/prisma/client.ts";
import {
  centsToDollars,
  formatFullDate,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  BATCH_TRANSACTION,
  type FinancePrismaClient,
  type FinancePrismaTx,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import {
  lockAccount,
  lockAccounts,
  lockPurchasesOf,
} from "@shepherdjerred/finance/server/row-lock.ts";
import { mergedIntoId } from "./account-links.ts";
import { mergeProfiles } from "@shepherdjerred/finance/server/benefits/profiles.ts";
import { ledgerDay } from "./date.ts";
import { ESTIMATED_SOURCE, refreshEstimatedBalance } from "./estimates.ts";
import { mergeRefs } from "./source-refs.ts";

export type AccountRecord = {
  readonly id: string;
  readonly name: string;
  readonly type: AccountType;
  readonly status: AccountStatus;
  readonly statusReason: string | null;
  readonly balance: number;
  readonly lastSyncedAt: string | null;
};

export type AccountAdmin = {
  readonly list: () => Promise<readonly AccountRecord[]>;
  readonly setStatus: (input: {
    readonly id: string;
    readonly status: AccountStatus;
    readonly reason: string;
  }) => Promise<AccountRecord>;
  readonly setBalance: (input: {
    readonly id: string;
    readonly balanceCents: bigint;
    readonly date: string;
  }) => Promise<AccountRecord>;
  /** Null forgets the limit. */
  readonly setLimit: (input: {
    readonly id: string;
    readonly limitCents: bigint | null;
    readonly date: string;
  }) => Promise<AccountRecord>;
  readonly merge: (input: {
    readonly fromId: string;
    readonly intoId: string;
  }) => Promise<{
    readonly into: AccountRecord;
    readonly movedTransactions: number;
  }>;
};

function toRecord(row: PrismaAccount): AccountRecord {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    status: row.status,
    statusReason: row.statusReason,
    balance: centsToDollars(row.balanceCents),
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
  };
}

async function requireAccount(
  tx: FinancePrismaTx,
  id: string,
): Promise<PrismaAccount> {
  const row = await lockAccount(tx, id);
  if (row === null) throw new Error(`Account not found: ${id}`);
  return row;
}

function dayUpTo(date: string, now: Date, what: string): Date {
  const day = new Date(`${date}T00:00:00.000Z`);
  if (day.getTime() > ledgerDay(now).getTime()) {
    throw new Error(`${what} date is in the future: ${date}`);
  }
  return day;
}

export function createAccountAdmin(
  prisma: FinancePrismaClient,
  clock: () => Date,
): AccountAdmin {
  return {
    async list() {
      const rows = await prisma.account.findMany({ orderBy: { name: "asc" } });
      return rows.map((row) => toRecord(row));
    },

    setStatus: ({ id, status, reason }) =>
      prisma.$transaction(async (tx) => {
        const before = await requireAccount(tx, id);
        const after = await tx.account.update({
          where: { id },
          data: {
            status,
            statusReason: reason,
            // Counting a merged account again undoes the merge.
            ...(status !== "excluded" && mergedIntoId(before) !== null
              ? {
                  externalRefs: mergeRefs(before.externalRefs, {
                    mergedInto: null,
                  }),
                }
              : {}),
          },
        });
        await tx.auditEvent.create({
          data: {
            actor: "operator",
            action: "account.set_status",
            entityType: "account",
            entityId: id,
            before: { status: before.status, reason: before.statusReason },
            after: { status, reason },
          },
        });
        return toRecord(after);
      }, BATCH_TRANSACTION),

    setBalance: ({ id, balanceCents, date }) =>
      prisma.$transaction(async (tx) => {
        const before = await requireAccount(tx, id);
        const asOfDate = dayUpTo(date, clock(), "Balance");
        const snapshots = await tx.balanceSnapshot.findMany({
          where: { accountId: id },
          orderBy: { asOfDate: "desc" },
        });
        const latest = snapshots.find((row) => row.source !== ESTIMATED_SOURCE);
        await tx.balanceSnapshot.upsert({
          where: { accountId_asOfDate: { accountId: id, asOfDate } },
          update: { balanceCents, source: "manual", createdAt: clock() },
          create: {
            accountId: id,
            asOfDate,
            balanceCents,
            source: "manual",
            createdAt: clock(),
          },
        });
        // An older value fills in history without changing today's.
        const isNewest =
          latest === undefined ||
          asOfDate.getTime() >= latest.asOfDate.getTime();
        const after = isNewest
          ? await tx.account.update({ where: { id }, data: { balanceCents } })
          : before;
        await refreshEstimatedBalance(tx, id, clock());
        await tx.auditEvent.create({
          data: {
            actor: "operator",
            action: "account.set_balance",
            entityType: "account",
            entityId: id,
            before: { balanceCents: before.balanceCents.toString() },
            after: {
              balanceCents: balanceCents.toString(),
              date: formatFullDate(asOfDate),
            },
          },
        });
        return toRecord(after);
      }, BATCH_TRANSACTION),

    setLimit: ({ id, limitCents, date }) =>
      prisma.$transaction(async (tx) => {
        const before = await requireAccount(tx, id);
        if (before.type !== "credit_card") {
          throw new Error(`${before.name} is not a credit card`);
        }
        const asOf = dayUpTo(date, clock(), "Limit");
        const after = await tx.account.update({
          where: { id },
          data: {
            creditLimitCents: limitCents,
            creditLimitSource: limitCents === null ? null : "manual",
            creditLimitAsOf: limitCents === null ? null : asOf,
          },
        });
        await tx.auditEvent.create({
          data: {
            actor: "operator",
            action: "account.set_limit",
            entityType: "account",
            entityId: id,
            before: {
              limitCents: before.creditLimitCents?.toString() ?? null,
              source: before.creditLimitSource,
            },
            after: { limitCents: limitCents?.toString() ?? null, date },
          },
        });
        return toRecord(after);
      }, BATCH_TRANSACTION),

    merge: ({ fromId, intoId }) =>
      prisma.$transaction(async (tx) => {
        if (fromId === intoId) {
          throw new Error("Cannot merge an account into itself");
        }
        await lockAccounts(tx, [fromId, intoId]);
        const from = await requireAccount(tx, fromId);
        const into = await requireAccount(tx, intoId);
        if (into.status === "excluded") {
          throw new Error(
            `${into.name} is excluded, so nothing can merge into it`,
          );
        }
        await lockPurchasesOf(tx, [fromId]);
        await mergeProfiles(tx, fromId, intoId);
        const moved = await tx.transaction.updateMany({
          where: { accountId: fromId },
          data: { accountId: intoId },
        });
        await tx.account.update({
          where: { id: fromId },
          data: {
            status: "excluded",
            statusReason: `Merged into ${into.name}`,
            externalRefs: mergeRefs(from.externalRefs, { mergedInto: intoId }),
          },
        });
        if (into.connectionId === null && from.connectionId !== null) {
          await tx.account.update({
            where: { id: intoId },
            data: { connectionId: from.connectionId },
          });
        }
        await refreshEstimatedBalance(tx, intoId, clock());
        await tx.auditEvent.create({
          data: {
            actor: "operator",
            action: "account.merge",
            entityType: "account",
            entityId: fromId,
            before: { name: from.name, status: from.status },
            after: { intoId, movedTransactions: moved.count },
          },
        });
        return { into: toRecord(into), movedTransactions: moved.count };
      }, BATCH_TRANSACTION),
  };
}
