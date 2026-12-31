import type {
  AuditEvent as PrismaAuditEvent,
  BudgetAllocation as PrismaBudgetAllocation,
  CategorizationRule as PrismaCategorizationRule,
  Category as PrismaCategory,
  CategoryGroup as PrismaCategoryGroup,
  RecurringSeries as PrismaRecurringSeries,
  SyncConnection as PrismaSyncConnection,
} from "#generated/prisma/client.ts";
import type {
  FinancePrismaClient,
  FinancePrismaTx,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";

import {
  createTransactionDelegate,
  type FakeFinanceState,
  toJsonValue,
  toNullableJsonValue,
} from "./fake-transactions.ts";

import { createAccountDelegates } from "./fake-accounts.ts";
import { createEmailDelegate } from "./fake-emails.ts";
import { createDocumentDelegates } from "./fake-documents.ts";

function createCategoryDelegates(
  state: FakeFinanceState,
): Pick<FinancePrismaTx, "categoryGroup" | "category" | "budgetAllocation"> {
  return {
    categoryGroup: {
      upsert: ({ where, create }) => {
        for (const group of state.categoryGroups.values()) {
          if (group.name === where.name) return Promise.resolve(group);
        }
        const now = new Date();
        const created: PrismaCategoryGroup = {
          id: crypto.randomUUID(),
          name: create.name,
          type: create.type,
          sortOrder: 0,
          isHidden: false,
          createdAt: now,
          updatedAt: now,
        };
        state.categoryGroups.set(created.id, created);
        return Promise.resolve(created);
      },
    },
    category: {
      findMany: (args) => {
        let list = [...state.categories.values()];
        if (args?.where?.type !== undefined) {
          list = list.filter((c) => c.type === args.where?.type);
        }
        if (args?.where?.isHidden !== undefined) {
          list = list.filter((c) => c.isHidden === args.where?.isHidden);
        }
        const monthFilter =
          typeof args?.include?.budgetAllocations === "object"
            ? args.include.budgetAllocations.where?.month
            : undefined;
        return Promise.resolve(
          list.map((cat) => ({
            ...cat,
            budgetAllocations: [...state.budgets.values()].filter(
              (b) =>
                b.categoryId === cat.id &&
                (monthFilter === undefined || b.month === monthFilter),
            ),
          })),
        );
      },
      findUnique: ({ where }) => {
        if ("id" in where) {
          return Promise.resolve(state.categories.get(where.id) ?? null);
        }
        for (const cat of state.categories.values()) {
          if (cat.name === where.name) return Promise.resolve(cat);
        }
        return Promise.resolve(null);
      },
      upsert: ({ where, create }) => {
        for (const cat of state.categories.values()) {
          if (cat.name === where.name) return Promise.resolve(cat);
        }
        const now = new Date();
        const created: PrismaCategory = {
          id: crypto.randomUUID(),
          groupId: create.groupId,
          name: create.name,
          icon: null,
          type: create.type,
          flexBucket: create.flexBucket ?? "flexible",
          isRollover: false,
          rolloverStartMonth: null,
          isHidden: false,
          sortOrder: 0,
          createdAt: now,
          updatedAt: now,
        };
        state.categories.set(created.id, created);
        return Promise.resolve(created);
      },
    },
    budgetAllocation: {
      upsert: ({ where, update, create }) => {
        const key = `${where.categoryId_month.categoryId}:${where.categoryId_month.month}`;
        const existing = state.budgets.get(key);
        const now = new Date();
        if (existing !== undefined) {
          const updated: PrismaBudgetAllocation = {
            ...existing,
            plannedCents: update.plannedCents,
            updatedAt: now,
          };
          state.budgets.set(key, updated);
          return Promise.resolve(updated);
        }
        const created: PrismaBudgetAllocation = {
          id: crypto.randomUUID(),
          categoryId: create.categoryId,
          month: create.month,
          plannedCents: create.plannedCents,
          rolloverAdjustmentCents: 0n,
          notes: null,
          createdAt: now,
          updatedAt: now,
        };
        state.budgets.set(key, created);
        return Promise.resolve(created);
      },
    },
  };
}

/** In-memory twin of the Prisma client for store tests. */
export function createFakeFinancePrisma(): {
  readonly prisma: FinancePrismaClient;
  readonly seedRule: (rule: PrismaCategorizationRule) => void;
  readonly seedRecurring: (series: PrismaRecurringSeries) => void;
  readonly seedConnection: (conn: PrismaSyncConnection) => void;
  readonly state: FakeFinanceState;
} {
  const state: FakeFinanceState = {
    accounts: new Map(),
    snapshots: new Map(),
    categoryGroups: new Map(),
    categories: new Map(),
    transactions: new Map(),
    budgets: new Map(),
    recurring: new Map(),
    rules: new Map(),
    connections: new Map(),
    audits: [],
    emails: new Map(),
    documents: new Map(),
    payslips: new Map(),
    disconnected: false,
  };

  const tx: FinancePrismaTx = {
    ...createAccountDelegates(state),
    ...createCategoryDelegates(state),
    financeEmailRef: createEmailDelegate(state),
    ...createDocumentDelegates(state),
    transaction: createTransactionDelegate(state),
    recurringSeries: {
      findMany: () =>
        Promise.resolve(
          [...state.recurring.values()].map((r) => ({
            ...r,
            account:
              r.accountId === null
                ? null
                : (state.accounts.get(r.accountId) ?? null),
            category:
              r.categoryId === null
                ? null
                : (state.categories.get(r.categoryId) ?? null),
            merchant: null,
          })),
        ),
    },
    categorizationRule: {
      findMany: () =>
        Promise.resolve(
          [...state.rules.values()]
            .toSorted((a, b) => a.priority - b.priority)
            .map((r) => ({
              ...r,
              targetCategory:
                r.targetCategoryId === null
                  ? null
                  : (state.categories.get(r.targetCategoryId) ?? null),
            })),
        ),
      findUnique: ({ where }) => {
        const found = state.rules.get(where.id);
        return Promise.resolve(
          found === undefined ? null : { ...found, targetCategory: null },
        );
      },
      update: ({ where, data }) => {
        const existing = state.rules.get(where.id);
        if (existing === undefined) {
          return Promise.reject(new Error(`Rule ${where.id} not found`));
        }
        const updated: PrismaCategorizationRule = {
          ...existing,
          isEnabled: data.isEnabled,
          updatedAt: new Date(),
        };
        state.rules.set(updated.id, updated);
        return Promise.resolve({ ...updated, targetCategory: null });
      },
    },
    syncConnection: {
      findMany: () =>
        Promise.resolve(
          [...state.connections.values()].map((c) => ({
            ...c,
            accounts: [...state.accounts.values()].filter(
              (a) => a.connectionId === c.id,
            ),
            driftEvents: [],
          })),
        ),
      updateMany: ({ where, data }) => {
        let count = 0;
        for (const [key, conn] of state.connections.entries()) {
          const providerOk =
            where.provider === undefined || conn.provider === where.provider;
          if (providerOk && conn.status !== "archived") {
            state.connections.set(key, {
              ...conn,
              ...data,
            });
            count += 1;
          }
        }
        return Promise.resolve({ count });
      },
      findFirst: ({ where }) =>
        Promise.resolve(
          [...state.connections.values()].find(
            (conn) =>
              (where.id === undefined || conn.id === where.id) &&
              (where.externalId === undefined ||
                conn.externalId === where.externalId),
          ) ?? null,
        ),
      create: ({ data }) => {
        const now = new Date();
        const created: PrismaSyncConnection = {
          status: "active",
          lastSyncedAt: null,
          lastError: null,
          ...data,
          id: crypto.randomUUID(),
          credentialsRef: null,
          metadata: {},
          createdAt: now,
          updatedAt: now,
        };
        state.connections.set(created.id, created);
        return Promise.resolve(created);
      },
      update: ({ where, data }) => {
        const existing = state.connections.get(where.id);
        if (existing === undefined) {
          return Promise.reject(new Error(`Connection ${where.id} not found`));
        }
        const updated = { ...existing, ...data };
        state.connections.set(updated.id, updated);
        return Promise.resolve(updated);
      },
    },
    auditEvent: {
      create: ({ data }) => {
        const created: PrismaAuditEvent = {
          id: crypto.randomUUID(),
          actor: data.actor,
          action: data.action,
          entityType: data.entityType,
          entityId: data.entityId,
          before: toNullableJsonValue(data.before),
          after: toNullableJsonValue(data.after),
          metadata: toJsonValue(data.metadata),
          createdAt: new Date(),
        };
        state.audits.push(created);
        return Promise.resolve(created);
      },
      findFirst: ({ where }) => {
        const matching = state.audits.filter(
          (a) =>
            a.entityType === where.entityType && a.entityId === where.entityId,
        );
        return Promise.resolve(matching.at(-1) ?? null);
      },
    },
  };

  const prisma: FinancePrismaClient = {
    ...tx,
    $transaction: async <T>(fn: (inner: FinancePrismaTx) => Promise<T>) =>
      fn(tx),
    $disconnect: () => {
      state.disconnected = true;
      return Promise.resolve();
    },
  };

  return {
    prisma,
    seedRule: (rule) => {
      state.rules.set(rule.id, rule);
    },
    seedRecurring: (series) => {
      state.recurring.set(series.id, series);
    },
    seedConnection: (conn) => {
      state.connections.set(conn.id, conn);
    },
    state,
  };
}
