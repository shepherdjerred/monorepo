import type {
  Account as PrismaAccount,
  ArchivedDocument as PrismaArchivedDocument,
  AuditEvent as PrismaAuditEvent,
  BalanceSnapshot as PrismaBalanceSnapshot,
  BudgetAllocation as PrismaBudgetAllocation,
  CategorizationRule as PrismaCategorizationRule,
  Category as PrismaCategory,
  CategoryGroup as PrismaCategoryGroup,
  FinanceEmailRef,
  Payslip as PrismaPayslip,
  Prisma,
  RecurringSeries as PrismaRecurringSeries,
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
  readonly budgets: Map<string, PrismaBudgetAllocation>;
  readonly recurring: Map<string, PrismaRecurringSeries>;
  readonly rules: Map<string, PrismaCategorizationRule>;
  readonly connections: Map<string, PrismaSyncConnection>;
  readonly audits: PrismaAuditEvent[];
  readonly emails: Map<string, FinanceEmailRef>;
  readonly documents: Map<string, PrismaArchivedDocument>;
  readonly payslips: Map<string, PrismaPayslip>;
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

function matchesTxFlags(
  t: PrismaTransaction,
  w: PrismaTransactionWhereInput,
): boolean {
  const checks = [
    w.isHidden === undefined || t.isHidden === w.isHidden,
    w.parentTransactionId === undefined ||
      t.parentTransactionId === w.parentTransactionId,
    w.needsReview === undefined || t.needsReview === w.needsReview,
    w.isTransfer === undefined || t.isTransfer === w.isTransfer,
    w.accountId === undefined || t.accountId === w.accountId,
    w.categoryId === undefined || t.categoryId === w.categoryId,
    w.isSplitParent === undefined || t.isSplitParent === w.isSplitParent,
    w.reviewedAt !== null || t.reviewedAt === null,
    w.reviewedAt?.not !== null || t.reviewedAt !== null,
    w.date?.gte === undefined || t.date.getTime() >= w.date.gte.getTime(),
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

function matchesTxExternalRefs(
  t: PrismaTransaction,
  w: PrismaTransactionWhereInput,
): boolean {
  if (w.externalRefs === undefined) return true;
  const key = w.externalRefs.path[0];
  const refs =
    typeof t.externalRefs === "object" &&
    t.externalRefs !== null &&
    !Array.isArray(t.externalRefs)
      ? t.externalRefs
      : {};
  return key !== undefined && refs[key] === w.externalRefs.equals;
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
    w.enrichments?.some === undefined &&
    matchesTxExternalRefs(t, w)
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
        args?.take === undefined ? list : list.slice(0, args.take);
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
    findFirst: ({ where }) => {
      const list = [...state.transactions.values()]
        .filter(
          (t) =>
            (where.needsReview === undefined ||
              t.needsReview === where.needsReview) &&
            (where.isHidden === undefined || t.isHidden === where.isHidden) &&
            (where.parentTransactionId === undefined ||
              t.parentTransactionId === where.parentTransactionId),
        )
        .toSorted((a, b) => b.date.getTime() - a.date.getTime());
      return Promise.resolve(list[0] ?? null);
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
        needsReview: data.needsReview ?? existing.needsReview,
        pending: data.pending ?? existing.pending,
        isTransfer: data.isTransfer ?? existing.isTransfer,
        reviewedAt:
          data.reviewedAt === undefined ? existing.reviewedAt : data.reviewedAt,
        reviewedBy:
          data.reviewedBy === undefined ? existing.reviewedBy : data.reviewedBy,
        isSplitParent: data.isSplitParent ?? existing.isSplitParent,
        merchantName: data.merchantName ?? existing.merchantName,
        amountCents: data.amountCents ?? existing.amountCents,
        date: data.date ?? existing.date,
        categoryId:
          data.categoryId === undefined ? existing.categoryId : data.categoryId,
        notes: data.notes === undefined ? existing.notes : data.notes,
        externalRefs:
          data.externalRefs === undefined
            ? existing.externalRefs
            : toJsonValue(data.externalRefs),
        updatedAt: new Date(),
      };
      state.transactions.set(updated.id, updated);
      return Promise.resolve(hydrateTx(state, updated));
    },
    updateMany: ({ where, data }) => {
      let count = 0;
      for (const [key, item] of state.transactions.entries()) {
        if (item.accountId !== where.accountId) continue;
        state.transactions.set(key, { ...item, accountId: data.accountId });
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
