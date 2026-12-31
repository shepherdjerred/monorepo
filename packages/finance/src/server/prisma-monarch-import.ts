import type {
  Account as PrismaAccount,
  CategoryType as PrismaCategoryType,
} from "#generated/prisma/client.ts";
import { categoryTypeForName } from "@shepherdjerred/finance/engine/flows.ts";
import type { ParsedMonarchTransaction } from "@shepherdjerred/finance/import/monarch-csv-types.ts";
import { buildMonarchImportPlan } from "@shepherdjerred/finance/import/monarch-csv.ts";
import {
  ESTIMATED_SOURCE,
  refreshEstimatedBalance,
} from "./ledger/estimates.ts";
import { mergeRefs, sourceIdsOf } from "./ledger/source-refs.ts";
import { formatFullDate } from "./prisma-store-mappers.ts";
import type {
  FinancePrismaTx,
  MonarchImportSummary,
} from "./prisma-store-types.ts";

function isUnconnected(account: PrismaAccount): boolean {
  return account.connectionId === null && account.externalId === null;
}

/** An export may fill gaps in a balance history but not rewrite live readings. */
async function daysReadLive(
  tx: FinancePrismaTx,
  accountId: string,
): Promise<ReadonlySet<string>> {
  const rows = await tx.balanceSnapshot.findMany({ where: { accountId } });
  return new Set(
    rows
      .filter(
        (row) =>
          row.source !== "monarch_csv" && row.source !== ESTIMATED_SOURCE,
      )
      .map((row) => formatFullDate(row.asOfDate)),
  );
}

async function upsertAccounts(
  tx: FinancePrismaTx,
  planAccounts: ReturnType<typeof buildMonarchImportPlan>["accounts"],
): Promise<Map<string, string>> {
  const accountIdsByName = new Map<string, string>();
  for (const acc of planAccounts) {
    const existing = await tx.account.findFirst({ where: { name: acc.name } });
    const lastActivityAt =
      acc.lastActivityDate === null
        ? null
        : new Date(`${acc.lastActivityDate}T00:00:00.000Z`);

    if (existing === null) {
      const created = await tx.account.create({
        data: {
          name: acc.name,
          type: acc.type,
          isAsset: acc.isAsset,
          status: acc.isArchived ? "closed" : "active",
          balanceCents: acc.latestBalanceCents,
          lastActivityAt,
        },
      });
      accountIdsByName.set(acc.name, created.id);
    } else {
      const updated = await tx.account.update({
        where: { id: existing.id },
        data: {
          type: acc.type,
          isAsset: acc.isAsset,
          // A connected account's own source is newer than an export.
          ...(acc.balanceSnapshotCount > 0 && isUnconnected(existing)
            ? { balanceCents: acc.latestBalanceCents }
            : {}),
          lastActivityAt,
        },
      });
      accountIdsByName.set(acc.name, updated.id);
    }
  }
  return accountIdsByName;
}

async function upsertTransactions(
  tx: FinancePrismaTx,
  newTransactions: readonly ParsedMonarchTransaction[],
  accountIdsByName: ReadonlyMap<string, string>,
): Promise<{
  readonly categoriesUpserted: number;
  readonly inserted: number;
  readonly skipped: number;
}> {
  const categoryGroupIds = new Map<PrismaCategoryType, string>();
  const categoryIdsByName = new Map<string, string>();
  let categoriesUpserted = 0;

  const ensureCategory = async (
    name: string,
    type: PrismaCategoryType,
  ): Promise<string> => {
    const cached = categoryIdsByName.get(name);
    if (cached !== undefined) return cached;

    let groupId = categoryGroupIds.get(type);
    if (groupId === undefined) {
      const groupName =
        type === "income"
          ? "Income"
          : type === "transfer"
            ? "Transfers"
            : "Expenses";
      const group = await tx.categoryGroup.upsert({
        where: { name: groupName },
        update: {},
        create: { name: groupName, type },
      });
      groupId = group.id;
      categoryGroupIds.set(type, groupId);
    }

    const category = await tx.category.upsert({
      where: { name },
      update: {},
      create: { name, groupId, type },
    });
    categoryIdsByName.set(name, category.id);
    categoriesUpserted += 1;
    return category.id;
  };

  let inserted = 0;
  let skipped = 0;
  for (const parsed of newTransactions) {
    const accountId = accountIdsByName.get(parsed.accountName);
    if (accountId === undefined) continue;

    const existing = await tx.transaction.findUnique({
      where: { dedupHash: parsed.dedupHash },
    });
    if (existing !== null) {
      // An earlier grooming run dropped some rows' references.
      if (sourceIdsOf(existing.externalRefs)["monarch"] === undefined) {
        await tx.transaction.update({
          where: { id: existing.id },
          data: {
            externalRefs: mergeRefs(existing.externalRefs, {
              ...parsed.externalRefs,
              source: "Monarch CSV",
            }),
          },
        });
      }
      skipped += 1;
      continue;
    }

    const categoryId =
      parsed.categoryName === null
        ? null
        : await ensureCategory(
            parsed.categoryName,
            categoryTypeForName(parsed.categoryName),
          );

    await tx.transaction.create({
      data: {
        accountId,
        categoryId,
        date: new Date(`${parsed.date}T00:00:00.000Z`),
        amountCents: parsed.amountCents,
        merchantName: parsed.merchantName,
        originalStatement: parsed.originalStatement,
        notes: parsed.notes,
        owner: parsed.owner,
        pending: parsed.pending,
        isTransfer: parsed.isTransfer,
        needsReview: parsed.needsReview,
        reviewedAt: parsed.reviewedAt,
        reviewedBy: parsed.reviewedBy,
        dedupHash: parsed.dedupHash,
        externalRefs: {
          ...parsed.externalRefs,
          source: "Monarch CSV",
        },
      },
    });
    inserted += 1;
  }

  return { categoriesUpserted, inserted, skipped };
}

/**
 * Idempotently imports Monarch Money CSV exports into PostgreSQL inside an
 * active Prisma transaction.
 */
export async function importMonarchDataTx(
  tx: FinancePrismaTx,
  transactionsCsv: string,
  balancesCsv?: string,
): Promise<MonarchImportSummary> {
  const plan = buildMonarchImportPlan({
    transactionsCsv,
    ...(balancesCsv === undefined ? {} : { balancesCsv }),
  });

  const accountIdsByName = await upsertAccounts(tx, plan.accounts);
  const txOutcome = await upsertTransactions(
    tx,
    plan.newTransactions,
    accountIdsByName,
  );

  const now = new Date();
  const liveDays = new Map<string, ReadonlySet<string>>();
  for (const accountId of accountIdsByName.values()) {
    liveDays.set(accountId, await daysReadLive(tx, accountId));
  }
  let balanceSnapshotsUpserted = 0;
  for (const bal of plan.balances) {
    const accountId = accountIdsByName.get(bal.accountName);
    if (accountId === undefined) continue;
    if (liveDays.get(accountId)?.has(bal.date) === true) continue;
    await tx.balanceSnapshot.upsert({
      where: {
        accountId_asOfDate: {
          accountId,
          asOfDate: new Date(`${bal.date}T00:00:00.000Z`),
        },
      },
      update: {
        balanceCents: bal.balanceCents,
        source: "monarch_csv",
        createdAt: now,
      },
      create: {
        accountId,
        asOfDate: new Date(`${bal.date}T00:00:00.000Z`),
        balanceCents: bal.balanceCents,
        source: "monarch_csv",
      },
    });
    balanceSnapshotsUpserted += 1;
  }
  for (const accountId of accountIdsByName.values()) {
    await refreshEstimatedBalance(tx, accountId, now);
  }

  return {
    accountsUpserted: plan.accounts.length,
    categoriesUpserted: txOutcome.categoriesUpserted,
    transactionsInserted: txOutcome.inserted,
    transactionsSkipped: plan.skippedDuplicateCount + txOutcome.skipped,
    balanceSnapshotsUpserted,
    errors: plan.errors,
  };
}
