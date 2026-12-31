/** Adds a source's rows to the ledger without counting anything twice. */

import type { Prisma } from "#generated/prisma/client.ts";
import { categoryTypeForName } from "@shepherdjerred/finance/engine/flows.ts";
import {
  findExistingRows,
  type LedgerRow,
} from "@shepherdjerred/finance/engine/matching.ts";
import { formatFullDate } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { FinancePrismaTx } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import {
  lockPurchasesOf,
  lockTransactions,
} from "@shepherdjerred/finance/server/row-lock.ts";
import { moveItems } from "@shepherdjerred/finance/server/split-items.ts";
import { resolveCategoryId } from "./categories.ts";
import { mergeRefs, sourceIdsOf } from "./source-refs.ts";

const DAY_MS = 86_400_000;
/** Wider than the matching window, so a row is found after its date moves. */
const LOOKUP_DAYS = 10;

export type IncomingTransaction = {
  readonly source: string;
  readonly sourceId: string;
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly purchaseDate?: string | undefined;
  readonly amountCents: bigint;
  readonly merchantName: string;
  readonly originalStatement: string | null;
  readonly category: string | undefined;
  readonly pending: boolean;
  readonly dedupHash: string;
  readonly refs: Prisma.InputJsonObject;
  readonly notes?: string;
};

export type IngestOutcome = {
  readonly id: string;
  readonly created: boolean;
  /** Every row the charge is, which is several when it is held item by item. */
  readonly matched: readonly LedgerRow[];
};

type StoredRow = LedgerRow & { readonly externalRefs: unknown };

function atMidnight(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

async function rowsAround(
  tx: FinancePrismaTx,
  incoming: IncomingTransaction,
): Promise<readonly StoredRow[]> {
  const day = atMidnight(incoming.date).getTime();
  const rows = await tx.transaction.findMany({
    where: {
      accountId: incoming.accountId,
      parentTransactionId: null,
      date: {
        gte: new Date(day - LOOKUP_DAYS * DAY_MS),
        lte: new Date(day + LOOKUP_DAYS * DAY_MS),
      },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    accountId: row.accountId,
    date: formatFullDate(row.date),
    amountCents: row.amountCents,
    pending: row.pending,
    merchant: row.merchantName,
    statement: row.originalStatement,
    sourceIds: sourceIdsOf(row.externalRefs),
    externalRefs: row.externalRefs,
  }));
}

/** Two real purchases can share a hash; the source's own id tells them apart. */
async function freeDedupHash(
  tx: FinancePrismaTx,
  incoming: IncomingTransaction,
): Promise<string> {
  const taken = await tx.transaction.findUnique({
    where: { dedupHash: incoming.dedupHash },
  });
  return taken === null
    ? incoming.dedupHash
    : `${incoming.dedupHash}:${incoming.source}:${incoming.sourceId}`;
}

/** A pending row posts, sometimes on another day or for another amount. */
async function settle(
  tx: FinancePrismaTx,
  id: string,
  incoming: IncomingTransaction,
): Promise<void> {
  const rows = await lockTransactions(tx, [id]);
  const row = rows.get(id);
  if (row === undefined) throw new Error(`No transaction ${id}`);
  const date = atMidnight(incoming.date);
  const { amountCents } = incoming;
  const { changes, refs } = await moveItems(tx, row, { amountCents, date });
  await tx.transaction.update({
    where: { id },
    data: {
      ...changes,
      pending: false,
      date,
      amountCents,
      externalRefs: mergeRefs(row.externalRefs, refs, {
        key: incoming.source,
        id: incoming.sourceId,
      }),
    },
  });
}

/**
 * Records a source's rows in order. Whatever they may match is locked first and
 * read after, so nothing that was saved in between is lost.
 */
export async function ingestTransactions(
  tx: FinancePrismaTx,
  incoming: readonly IncomingTransaction[],
): Promise<readonly IngestOutcome[]> {
  const days = incoming.map((row) => atMidnight(row.date).getTime());
  if (days.length === 0) return [];
  await lockPurchasesOf(
    tx,
    [...new Set(incoming.map((row) => row.accountId))],
    {
      from: new Date(Math.min(...days) - LOOKUP_DAYS * DAY_MS),
      to: new Date(Math.max(...days) + LOOKUP_DAYS * DAY_MS),
    },
  );
  const outcomes: IngestOutcome[] = [];
  for (const row of incoming) outcomes.push(await ingestTransaction(tx, row));
  return outcomes;
}

/**
 * Records one row: updates the row it describes if the ledger has it, and
 * creates it otherwise. A person's category and notes are never replaced.
 */
async function ingestTransaction(
  tx: FinancePrismaTx,
  incoming: IncomingTransaction,
): Promise<IngestOutcome> {
  const source = { key: incoming.source, id: incoming.sourceId };
  const rows = await rowsAround(tx, incoming);
  const [first, ...rest] = findExistingRows(
    {
      ...incoming,
      merchant: incoming.merchantName,
      statement: incoming.originalStatement,
    },
    rows,
  );
  const matched = first === undefined ? [] : [first, ...rest];
  for (const match of matched) {
    const stored = rows.find((row) => row.id === match.id);
    const settles = rest.length === 0 && match.pending && !incoming.pending;
    if (settles) {
      await settle(tx, match.id, incoming);
      continue;
    }
    await tx.transaction.update({
      where: { id: match.id },
      data: { externalRefs: mergeRefs(stored?.externalRefs, {}, source) },
    });
  }
  if (first !== undefined) return { id: first.id, created: false, matched };

  const created = await tx.transaction.create({
    data: {
      accountId: incoming.accountId,
      categoryId:
        incoming.category === undefined
          ? null
          : await resolveCategoryId(tx, incoming.category),
      date: atMidnight(incoming.date),
      amountCents: incoming.amountCents,
      merchantName: incoming.merchantName,
      originalStatement: incoming.originalStatement,
      notes: incoming.notes ?? null,
      pending: incoming.pending,
      isTransfer:
        incoming.category !== undefined &&
        categoryTypeForName(incoming.category) === "transfer",
      needsReview: true,
      dedupHash: await freeDedupHash(tx, incoming),
      externalRefs: mergeRefs({}, incoming.refs, source),
    },
  });
  return { id: created.id, created: true, matched };
}
