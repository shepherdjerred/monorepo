import { memoryInvestments } from "@shepherdjerred/finance/server/investments/memory.ts";
import type {
  AuditEvent as PrismaAuditEvent,
  BenefitProfile,
  RecurringSeries,
  CategorizationRule as PrismaCategorizationRule,
  Category as PrismaCategory,
  CategoryGroup as PrismaCategoryGroup,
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
import { createCreditScoreDelegate } from "./fake-credit.ts";

function createCategoryDelegates(
  state: FakeFinanceState,
): Pick<FinancePrismaTx, "categoryGroup" | "category"> {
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
        return Promise.resolve(list);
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
          flexBucket: "flexible",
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
  };
}

function createRecurringDelegate(): FinancePrismaTx["recurringSeries"] {
  const schedules = new Map<string, RecurringSeries>();
  return {
    findMany: () => Promise.resolve([...schedules.values()]),
    upsert: ({ where, create, update }) => {
      const original = schedules.get(where.id);
      const now = new Date();
      const row =
        original === undefined
          ? {
              ...create,
              accountId: null,
              categoryId: null,
              merchantId: null,
              lastAmountCents: null,
              lastSeenDate: null,
              createdAt: now,
              updatedAt: now,
            }
          : { ...original, ...update, updatedAt: now };
      schedules.set(row.id, row);
      return Promise.resolve(row);
    },
  };
}

/** In-memory twin of the Prisma client for store tests. */
export function createFakeFinancePrisma(): {
  readonly prisma: FinancePrismaClient;
  readonly seedRule: (rule: PrismaCategorizationRule) => void;
  readonly seedConnection: (conn: PrismaSyncConnection) => void;
  readonly state: FakeFinanceState;
} {
  const state: FakeFinanceState = {
    accounts: new Map(),
    snapshots: new Map(),
    categoryGroups: new Map(),
    categories: new Map(),
    transactions: new Map(),
    rules: new Map(),
    connections: new Map(),
    audits: [],
    emails: new Map(),
    documents: new Map(),
    payslips: new Map(),
    creditScores: new Map(),
    disconnected: false,
  };

  const profiles = new Map<string, BenefitProfile>();
  const tx: FinancePrismaTx = {
    recurringSeries: createRecurringDelegate(),
    benefitProfile: {
      findMany: () => Promise.resolve([...profiles.values()]),
      findUnique: ({ where }) =>
        Promise.resolve(profiles.get(where.accountId) ?? null),
      upsert: ({ where, create, update }) => {
        const data = profiles.has(where.accountId) ? update : create;
        const row = {
          accountId: where.accountId,
          settings: toJsonValue(data.settings),
          decisions: toJsonValue(data.decisions),
          updatedAt: new Date(),
        };
        profiles.set(where.accountId, row);
        return Promise.resolve(row);
      },
      delete: ({ where }) => {
        const row = profiles.get(where.accountId);
        if (row === undefined) throw new Error("Missing profile");
        profiles.delete(where.accountId);
        return Promise.resolve(row);
      },
    },
    ...createAccountDelegates(state),
    ...createCategoryDelegates(state),
    financeEmailRef: createEmailDelegate(state),
    creditScore: createCreditScoreDelegate(state.creditScores),
    ...createDocumentDelegates(state),
    ...memoryInvestments(),
    transaction: createTransactionDelegate(state),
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
            a.entityType === where.entityType &&
            a.entityId === where.entityId &&
            where.action?.in.includes(a.action) !== false,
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
    seedConnection: (conn) => {
      state.connections.set(conn.id, conn);
    },
    state,
  };
}
