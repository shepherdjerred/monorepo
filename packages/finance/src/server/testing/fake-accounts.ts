import type {
  Account as PrismaAccount,
  BalanceSnapshot as PrismaBalanceSnapshot,
} from "#generated/prisma/client.ts";
import type { FinancePrismaTx } from "@shepherdjerred/finance/server/prisma-store-types.ts";

import {
  changed,
  type FakeFinanceState,
  toJsonValue,
} from "./fake-transactions.ts";

export function createAccountDelegates(
  state: FakeFinanceState,
): Pick<FinancePrismaTx, "account" | "balanceSnapshot"> {
  return {
    account: {
      findMany: (args) => {
        let list = [...state.accounts.values()];
        if (args?.where?.status !== undefined) {
          list = list.filter((a) => a.status === args.where?.status);
        }
        return Promise.resolve(
          list
            .toSorted((a, b) => a.name.localeCompare(b.name))
            .map((a) => ({
              ...a,
              connection:
                a.connectionId === null
                  ? null
                  : (state.connections.get(a.connectionId) ?? null),
            })),
        );
      },
      findFirst: ({ where }) => {
        for (const acc of state.accounts.values()) {
          if (where.id !== undefined && acc.id === where.id) {
            return Promise.resolve(acc);
          }
          if (
            where.externalId !== undefined &&
            acc.externalId === where.externalId
          ) {
            return Promise.resolve(acc);
          }
          if (where.name !== undefined && acc.name === where.name) {
            return Promise.resolve(acc);
          }
        }
        return Promise.resolve(null);
      },
      create: ({ data }) => {
        const now = new Date();
        const created: PrismaAccount = {
          id: crypto.randomUUID(),
          connectionId: data.connectionId ?? null,
          name: data.name,
          officialName: null,
          institutionName: data.institutionName ?? null,
          mask: data.mask ?? null,
          type: data.type,
          subtype: null,
          currency: "USD",
          balanceCents: data.balanceCents ?? 0n,
          availableCents: data.availableCents ?? null,
          creditLimitCents: data.creditLimitCents ?? null,
          creditLimitSource: data.creditLimitSource ?? null,
          creditLimitAsOf: data.creditLimitAsOf ?? null,
          isAsset: data.isAsset,
          isHidden: false,
          isArchived: false,
          status: data.status ?? "active",
          statusReason: data.statusReason ?? null,
          externalId: data.externalId ?? null,
          externalRefs: toJsonValue(data.externalRefs),
          lastActivityAt: data.lastActivityAt ?? null,
          lastSyncedAt: data.lastSyncedAt ?? null,
          createdAt: now,
          updatedAt: now,
        };
        state.accounts.set(created.id, created);
        return Promise.resolve(created);
      },
      update: ({ where, data }) => {
        const existing = state.accounts.get(where.id);
        if (existing === undefined) {
          return Promise.reject(new Error(`Account ${where.id} not found`));
        }
        const updated: PrismaAccount = {
          ...existing,
          connectionId: changed(data.connectionId, existing.connectionId),
          type: data.type ?? existing.type,
          isAsset: data.isAsset ?? existing.isAsset,
          status: data.status ?? existing.status,
          statusReason: changed(data.statusReason, existing.statusReason),
          balanceCents: data.balanceCents ?? existing.balanceCents,
          availableCents: changed(data.availableCents, existing.availableCents),
          creditLimitCents: changed(
            data.creditLimitCents,
            existing.creditLimitCents,
          ),
          creditLimitSource: changed(
            data.creditLimitSource,
            existing.creditLimitSource,
          ),
          creditLimitAsOf: changed(
            data.creditLimitAsOf,
            existing.creditLimitAsOf,
          ),
          externalId: changed(data.externalId, existing.externalId),
          institutionName: changed(
            data.institutionName,
            existing.institutionName,
          ),
          mask: changed(data.mask, existing.mask),
          lastActivityAt: changed(data.lastActivityAt, existing.lastActivityAt),
          lastSyncedAt: changed(data.lastSyncedAt, existing.lastSyncedAt),
          externalRefs:
            data.externalRefs === undefined
              ? existing.externalRefs
              : toJsonValue(data.externalRefs),
          updatedAt: new Date(),
        };
        state.accounts.set(updated.id, updated);
        return Promise.resolve(updated);
      },
    },
    balanceSnapshot: {
      findMany: (args) => {
        const direction = args?.orderBy?.asOfDate === "desc" ? -1 : 1;
        return Promise.resolve(
          [...state.snapshots.values()]
            .filter(
              ({ accountId, asOfDate }) =>
                accountId === (args?.where?.accountId ?? accountId) &&
                asOfDate >= (args?.where?.asOfDate?.gte ?? asOfDate) &&
                asOfDate <= (args?.where?.asOfDate?.lte ?? asOfDate),
            )
            .toSorted(
              (a, b) =>
                direction * (a.asOfDate.getTime() - b.asOfDate.getTime()),
            ),
        );
      },
      upsert: ({ where, update, create }) => {
        const key = `${where.accountId_asOfDate.accountId}:${where.accountId_asOfDate.asOfDate.toISOString()}`;
        const existing = state.snapshots.get(key);
        if (existing !== undefined) {
          const updated: PrismaBalanceSnapshot = {
            ...existing,
            balanceCents: update.balanceCents,
            availableCents: changed(
              update.availableCents,
              existing.availableCents,
            ),
            source: update.source,
            createdAt: update.createdAt ?? existing.createdAt,
          };
          state.snapshots.set(key, updated);
          return Promise.resolve(updated);
        }
        const created: PrismaBalanceSnapshot = {
          id: crypto.randomUUID(),
          accountId: create.accountId,
          asOfDate: create.asOfDate,
          balanceCents: create.balanceCents,
          availableCents: create.availableCents ?? null,
          source: create.source,
          createdAt: create.createdAt ?? new Date(),
        };
        state.snapshots.set(key, created);
        return Promise.resolve(created);
      },
    },
  };
}
