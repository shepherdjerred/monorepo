import type {
  Account as PrismaAccount,
  ArchivedDocument as PrismaArchivedDocument,
  AuditEvent as PrismaAuditEvent,
  BalanceSnapshot as PrismaBalanceSnapshot,
  CategorizationRule as PrismaCategorizationRule,
  Category as PrismaCategory,
  CategoryGroup as PrismaCategoryGroup,
  CreditScore as PrismaCreditScore,
  FinanceEmailRef,
  Payslip as PrismaPayslip,
  Prisma,
  SyncConnection as PrismaSyncConnection,
  Transaction as PrismaTransaction,
} from "#generated/prisma/client.ts";
import { z } from "zod";
import type {
  FinancePrismaTx,
  PrismaTransactionWhereInput,
  PrismaTransactionWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";

const JsonValueSchema: z.ZodType<Prisma.JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonValueSchema),
    z.record(z.string(), JsonValueSchema),
  ]),
);

export function toJsonValue(
  value: Prisma.InputJsonValue | undefined,
): Prisma.JsonValue {
  if (value === undefined) return {};
  return JsonValueSchema.parse(structuredClone(value));
}

export function toNullableJsonValue(
  value: Prisma.InputJsonValue | undefined,
): Prisma.JsonValue {
  if (value === undefined) return null;
  return JsonValueSchema.parse(structuredClone(value));
}

export type FakeFinanceState = {
  readonly accounts: Map<string, PrismaAccount>;
  readonly snapshots: Map<string, PrismaBalanceSnapshot>;
  readonly categoryGroups: Map<string, PrismaCategoryGroup>;
  readonly categories: Map<string, PrismaCategory>;
  readonly transactions: Map<string, PrismaTransaction>;
  readonly rules: Map<string, PrismaCategorizationRule>;
  readonly connections: Map<string, PrismaSyncConnection>;
  readonly audits: PrismaAuditEvent[];
  readonly emails: Map<string, FinanceEmailRef>;
  readonly documents: Map<string, PrismaArchivedDocument>;
  readonly payslips: Map<string, PrismaPayslip>;
  readonly creditScores: Map<string, PrismaCreditScore>;
  disconnected: boolean;
};

function hydrateTx(
  state: FakeFinanceState,
  tx: PrismaTransaction,
): PrismaTransactionWithRelations {
  const splitChildren = [...state.transactions.values()]
    .filter((child) => child.parentTransactionId === tx.id)
    .map((child) => ({
      ...child,
      category:
        child.categoryId === null
          ? null
          : (state.categories.get(child.categoryId) ?? null),
    }));
  return {
    ...tx,
    account: state.accounts.get(tx.accountId) ?? null,
    category:
      tx.categoryId === null
        ? null
        : (state.categories.get(tx.categoryId) ?? null),
    splitChildren,
    emailRefs: [...state.emails.values()]
      .filter((e) => e.transactionId === tx.id)
      .map(({ subject }) => ({ subject })),
    enrichments: [],
  };
}

function matchesStringFilter(
  value: string | null | undefined,
  filter:
    | string
    | { readonly contains?: string; readonly mode?: "insensitive" },
): boolean {
  if (typeof filter === "string") return value === filter;
  if (filter.contains === undefined) return true;
  if (value === null || value === undefined) return false;
  return filter.mode === "insensitive"
    ? value.toLowerCase().includes(filter.contains.toLowerCase())
    : value.includes(filter.contains);
}

/** Moves on with every write, even two in the same millisecond. */
function nextVersion(row: PrismaTransaction): Date {
  return new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
}

/** Prisma leaves a column alone when its value is undefined. */
export function changed<T>(next: T | undefined, now: T): T {
  if (next === undefined) return now;
  return next;
}

function matchesTxFlags(
  t: PrismaTransaction,
  w: PrismaTransactionWhereInput,
): boolean {
  const equal = [
    "isHidden",
    "parentTransactionId",
    "needsReview",
    "isTransfer",
    "accountId",
    "categoryId",
    "isSplitParent",
  ] as const;
  const checks = [
    w.id === undefined || w.id.in.includes(t.id),
    equal.every((key) => w[key] === undefined || t[key] === w[key]),
    w.reviewedAt !== null || t.reviewedAt === null,
    w.reviewedAt?.not !== null || t.reviewedAt !== null,
    w.date?.gte === undefined || t.date.getTime() >= w.date.gte.getTime(),
    w.createdAt === undefined ||
      t.createdAt.getTime() > w.createdAt.gt.getTime(),
    w.date?.lte === undefined || t.date.getTime() <= w.date.lte.getTime(),
  ];
  return checks.every(Boolean);
}

function matchesOptionalString(
  value: string | null | undefined,
  filter:
    | string
    | { readonly contains?: string; readonly mode?: "insensitive" }
    | null
    | undefined,
): boolean {
  if (filter === undefined || filter === null) return true;
  return matchesStringFilter(value, filter);
}

function matchesSplitChildren(
  state: FakeFinanceState,
  t: PrismaTransaction,
  w: PrismaTransactionWhereInput,
): boolean {
  const name = w.splitChildren?.some.category.name;
  return (
    name === undefined ||
    [...state.transactions.values()].some(
      (child) =>
        child.parentTransactionId === t.id &&
        child.categoryId !== null &&
        state.categories.get(child.categoryId)?.name === name,
    )
  );
}

function matchesTxAccount(
  state: FakeFinanceState,
  t: PrismaTransaction,
  w: PrismaTransactionWhereInput,
): boolean {
  const account = state.accounts.get(t.accountId);
  const excluded = w.account?.status?.not;
  return (
    (excluded === undefined || account?.status !== excluded) &&
    matchesOptionalString(account?.name, w.account?.name)
  );
}

function matchesTxTextAndRelations(
  state: FakeFinanceState,
  t: PrismaTransaction,
  w: PrismaTransactionWhereInput,
): boolean {
  const catName =
    t.categoryId === null ? null : state.categories.get(t.categoryId)?.name;
  return (
    matchesTxAccount(state, t, w) &&
    matchesOptionalString(t.merchantName, w.merchantName) &&
    matchesOptionalString(t.originalStatement, w.originalStatement) &&
    matchesOptionalString(t.notes, w.notes) &&
    matchesOptionalString(catName, w.category?.name) &&
    matchesSplitChildren(state, t, w)
  );
}

function matchesTxWhere(
  state: FakeFinanceState,
  t: PrismaTransaction,
  w: PrismaTransactionWhereInput | undefined,
): boolean {
  if (w === undefined) return true;
  if (!matchesTxFlags(t, w)) return false;
  if (!matchesTxTextAndRelations(state, t, w)) return false;
  if (
    w.AND !== undefined &&
    !w.AND.every((sub) => matchesTxWhere(state, t, sub))
  ) {
    return false;
  }
  if (
    w.OR !== undefined &&
    !w.OR.some((sub) => matchesTxWhere(state, t, sub))
  ) {
    return false;
  }
  return true;
}

export function createTransactionDelegate(
  state: FakeFinanceState,
): FinancePrismaTx["transaction"] {
  return {
    findMany: (args) => {
      const list = [...state.transactions.values()]
        .filter((t) => matchesTxWhere(state, t, args?.where))
        .toSorted((a, b) => b.date.getTime() - a.date.getTime());
      const bounded =
        args?.take === undefined
          ? list
          : list.slice(args.skip ?? 0, (args.skip ?? 0) + args.take);
      return Promise.resolve(bounded.map((t) => hydrateTx(state, t)));
    },
    count: (args) => {
      const count = [...state.transactions.values()].filter((t) =>
        matchesTxWhere(state, t, args?.where),
      ).length;
      return Promise.resolve(count);
    },
    findUnique: ({ where }) => {
      if ("id" in where) {
        const found = state.transactions.get(where.id);
        return Promise.resolve(
          found === undefined ? null : hydrateTx(state, found),
        );
      }
      for (const item of state.transactions.values()) {
        if (item.dedupHash === where.dedupHash) {
          return Promise.resolve(hydrateTx(state, item));
        }
      }
      return Promise.resolve(null);
    },
    findFirst: ({ where, orderBy }) => {
      const direction = orderBy?.date === "asc" ? 1 : -1;
      const [first] = [...state.transactions.values()]
        .filter((t) => matchesTxWhere(state, t, where))
        .toSorted((a, b) => direction * (a.date.getTime() - b.date.getTime()));
      return Promise.resolve(first ?? null);
    },
    create: ({ data }) => {
      const now = new Date();
      const created: PrismaTransaction = {
        id: crypto.randomUUID(),
        accountId: data.accountId,
        categoryId: data.categoryId ?? null,
        merchantId: null,
        parentTransactionId: data.parentTransactionId ?? null,
        recurringSeriesId: null,
        date: data.date,
        amountCents: data.amountCents,
        merchantName: data.merchantName,
        originalStatement: data.originalStatement ?? null,
        notes: data.notes ?? null,
        owner: data.owner ?? null,
        pending: data.pending ?? false,
        isTransfer: data.isTransfer ?? false,
        flowOverride: data.flowOverride ?? null,
        isHidden: false,
        isSplitParent: data.isSplitParent ?? false,
        needsReview: data.needsReview ?? false,
        reviewedAt: data.reviewedAt ?? null,
        reviewedBy: data.reviewedBy ?? null,
        flaggedAt: null,
        dedupHash: data.dedupHash,
        externalRefs: toJsonValue(data.externalRefs),
        createdAt: now,
        updatedAt: now,
      };
      state.transactions.set(created.id, created);
      return Promise.resolve(hydrateTx(state, created));
    },
    update: ({ where, data }) => {
      const existing = state.transactions.get(where.id);
      if (existing === undefined) {
        return Promise.reject(new Error(`Transaction ${where.id} not found`));
      }
      const updated: PrismaTransaction = {
        ...existing,
        needsReview: changed(data.needsReview, existing.needsReview),
        pending: changed(data.pending, existing.pending),
        isTransfer: changed(data.isTransfer, existing.isTransfer),
        reviewedAt: changed(data.reviewedAt, existing.reviewedAt),
        reviewedBy: changed(data.reviewedBy, existing.reviewedBy),
        flaggedAt: changed(data.flaggedAt, existing.flaggedAt),
        isSplitParent: changed(data.isSplitParent, existing.isSplitParent),
        isHidden: changed(data.isHidden, existing.isHidden),
        flowOverride: changed(data.flowOverride, existing.flowOverride),
        merchantName: changed(data.merchantName, existing.merchantName),
        amountCents: changed(data.amountCents, existing.amountCents),
        date: changed(data.date, existing.date),
        categoryId: changed(data.categoryId, existing.categoryId),
        notes: changed(data.notes, existing.notes),
        externalRefs:
          data.externalRefs === undefined
            ? existing.externalRefs
            : toJsonValue(data.externalRefs),
        updatedAt: nextVersion(existing),
      };
      state.transactions.set(updated.id, updated);
      return Promise.resolve(hydrateTx(state, updated));
    },
    updateMany: ({ where, data }) => {
      let count = 0;
      for (const [key, item] of state.transactions.entries()) {
        const isMatch =
          "accountId" in where
            ? item.accountId === where.accountId
            : item.parentTransactionId === where.parentTransactionId;
        if (!isMatch) continue;
        state.transactions.set(key, {
          ...item,
          ...data,
          updatedAt: nextVersion(item),
        });
        count += 1;
      }
      return Promise.resolve({ count });
    },
    deleteMany: ({ where }) => {
      let count = 0;
      for (const [key, item] of state.transactions.entries()) {
        if (item.parentTransactionId === where.parentTransactionId) {
          state.transactions.delete(key);
          count += 1;
        }
      }
      return Promise.resolve({ count });
    },
  };
}
