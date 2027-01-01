/** Lists of transactions, and everything known about one. */

import type { FlowType } from "@shepherdjerred/finance/engine/flows.ts";
import { lastDayOfMonth } from "@shepherdjerred/finance/engine/months.ts";
import {
  AUTO_REVIEWER,
  readGroomingRecord,
} from "@shepherdjerred/finance/server/grooming/apply.ts";
import { ledgerDay } from "@shepherdjerred/finance/server/ledger/date.ts";
import { flowOf } from "@shepherdjerred/finance/server/ledger/flows.ts";
import {
  formatFullDate,
  mapTransaction,
  UNCATEGORIZED,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import {
  AWAITING_REVIEW,
  type FinancePrismaClient,
  type PrismaTransactionWhereInput,
  type PrismaTransactionWithRelations,
  TX_INCLUDE,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import type { TransactionRow } from "@shepherdjerred/finance/server/types.ts";
import { isUsual, loadQueue, type Suggestion } from "./suggestions.ts";
import { loadLedger, type SurpriseView } from "./surprises.ts";

export type TransactionFilter = {
  readonly search?: string | undefined;
  readonly accountId?: string | undefined;
  readonly category?: string | undefined;
  readonly month?: string | undefined;
  readonly show?: "all" | "review" | "splits" | "hidden" | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
};

export type TransactionPage = {
  readonly transactions: readonly TransactionRow[];
  readonly total: number;
};

export type Receipt = {
  readonly id: string;
  readonly subject: string;
  readonly from: string;
  readonly receivedAt: string;
};

export type TransactionDetail = TransactionRow & {
  readonly statement: string | null;
  /** What it does to the month's figures. */
  readonly countsAs: FlowType;
  readonly receipts: readonly Receipt[];
  /** Who filed it: a person, or Finance on its own. */
  readonly filedBy: "person" | "finance" | null;
  readonly filedOn: string | null;
  /** Why this category was picked or suggested. */
  readonly reason: string | null;
  readonly surprises: readonly SurpriseView[];
};

export type ReviewItem = {
  readonly transaction: TransactionRow;
  readonly suggestion: Suggestion | null;
  readonly reason: string | null;
  /** What stands out against this person's own history, worst first. */
  readonly surprises: readonly SurpriseView[];
  /** Nothing stands out, so it can be accepted with the others. */
  readonly isUsual: boolean;
};

export type TransactionReads = {
  readonly list: (filter: TransactionFilter) => Promise<TransactionPage>;
  readonly get: (id: string) => Promise<TransactionDetail | null>;
  readonly waitingCount: () => Promise<number>;
  readonly routine: () => Promise<string[]>;
  readonly actionable: () => Promise<readonly ReviewItem[]>;
  readonly queue: () => Promise<readonly ReviewItem[]>;
};

const DEFAULT_LIMIT = 100;

function searchWhere(search: string): PrismaTransactionWhereInput {
  const ci = { contains: search, mode: "insensitive" } as const;
  return {
    OR: [
      { merchantName: ci },
      { originalStatement: ci },
      { notes: ci },
      { category: { name: ci } },
      { account: { name: ci } },
    ],
  };
}

/** A split purchase is in every category its items are in. */
function categoryWhere(category: string): PrismaTransactionWhereInput {
  return category === UNCATEGORIZED
    ? {
        isSplitParent: false,
        OR: [{ categoryId: null }, { category: { name: category } }],
      }
    : {
        OR: [
          { isSplitParent: false, category: { name: category } },
          { splitChildren: { some: { category: { name: category } } } },
        ],
      };
}

function buildWhere(filter: TransactionFilter): PrismaTransactionWhereInput {
  const search = filter.search?.trim() ?? "";
  const { month, category, accountId, show } = filter;
  return {
    parentTransactionId: null,
    isHidden: show === "hidden",
    AND: [
      ...(show === "review" ? [AWAITING_REVIEW] : []),
      ...(show === "splits" ? [{ isSplitParent: true }] : []),
      ...(accountId === undefined ? [] : [{ accountId }]),
      ...(category === undefined ? [] : [categoryWhere(category)]),
      ...(search === "" ? [] : [searchWhere(search)]),
      ...(month === undefined
        ? []
        : [
            {
              date: {
                gte: new Date(`${month}-01T00:00:00.000Z`),
                lte: new Date(`${lastDayOfMonth(month)}T00:00:00.000Z`),
              },
            },
          ]),
    ],
  };
}

function toDetail(
  row: PrismaTransactionWithRelations,
  receipts: readonly Receipt[],
  surprises: readonly SurpriseView[],
): TransactionDetail {
  if (row.account === null || row.account === undefined) {
    throw new Error(`Transaction ${row.id} has no account`);
  }
  const reason = readGroomingRecord(row.externalRefs)?.reason ?? "";
  return {
    ...mapTransaction(row),
    statement: row.originalStatement,
    countsAs: flowOf(row),
    receipts,
    filedBy:
      row.reviewedBy === null
        ? null
        : row.reviewedBy === AUTO_REVIEWER
          ? "finance"
          : "person",
    filedOn:
      row.reviewedAt === null
        ? null
        : formatFullDate(ledgerDay(row.reviewedAt)),
    reason: reason === "" ? null : reason,
    surprises,
  };
}

export function createTransactionReads(
  prisma: FinancePrismaClient,
  today: () => Date,
): TransactionReads {
  return {
    async list(filter) {
      const where = buildWhere(filter);
      const [rows, total] = await Promise.all([
        prisma.transaction.findMany({
          where,
          include: TX_INCLUDE,
          orderBy: [{ date: "desc" }, { createdAt: "desc" }, { id: "desc" }],
          take: filter.limit ?? DEFAULT_LIMIT,
          skip: filter.offset ?? 0,
        }),
        prisma.transaction.count({ where }),
      ]);
      return { transactions: rows.map((row) => mapTransaction(row)), total };
    },

    async get(id) {
      const [row, emails, ledger] = await Promise.all([
        prisma.transaction.findUnique({ where: { id }, include: TX_INCLUDE }),
        prisma.financeEmailRef.findMany({ where: { transactionId: id } }),
        loadLedger(prisma),
      ]);
      return row === null
        ? null
        : toDetail(
            row,
            emails.map((email) => ({
              id: email.id,
              subject: email.subject,
              from: email.fromAddress,
              receivedAt: email.receivedAt.toISOString(),
            })),
            ledger.judge([id])(id).views,
          );
    },

    waitingCount: () => prisma.transaction.count({ where: AWAITING_REVIEW }),

    async routine() {
      const start = new Date(today());
      start.setUTCDate(start.getUTCDate() - 29);
      const items = await loadQueue(prisma);
      return items
        .filter(
          (item) =>
            item.row.date >= start &&
            !item.row.pending &&
            item.suggestion?.isMatch === true &&
            isUsual(item),
        )
        .map((item) => item.row.id);
    },
    async actionable() {
      const start = new Date(today());
      start.setUTCDate(start.getUTCDate() - 29);
      const since = formatFullDate(start);
      const items = await this.queue();
      return items.filter(
        ({ transaction, isUsual: usual }) =>
          transaction.flagged ||
          (!transaction.pending && transaction.date >= since && !usual),
      );
    },

    async queue() {
      const items = await loadQueue(prisma);
      return items.map((item) => ({
        transaction: mapTransaction(item.row),
        suggestion: item.suggestion,
        reason: item.reason,
        surprises: item.judged.views,
        isUsual: isUsual(item),
      }));
    },
  };
}
