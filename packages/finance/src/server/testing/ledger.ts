import type {
  AccountStatus,
  AccountType,
  FlowType,
  Prisma,
} from "#generated/prisma/client.ts";
import { categoryTypeForName } from "@shepherdjerred/finance/engine/flows.ts";
import { PrismaFinanceStore } from "@shepherdjerred/finance/server/prisma-store.ts";
import { createFakeFinancePrisma } from "./fake-prisma.ts";

export const LEDGER_NOW = new Date("2030-04-20T20:00:00.000Z");

/** An empty ledger on the in-memory database, with shorthand to fill it. */
export function createTestLedger(now = LEDGER_NOW) {
  const fake = createFakeFinancePrisma();
  const store = new PrismaFinanceStore(fake.prisma, { clock: () => now });
  let rows = 0;

  async function category(name: string): Promise<string> {
    const type = categoryTypeForName(name);
    const group = await fake.prisma.categoryGroup.upsert({
      where: { name: type },
      update: {},
      create: { name: type, type },
    });
    const row = await fake.prisma.category.upsert({
      where: { name },
      update: {},
      create: { name, groupId: group.id, type },
    });
    return row.id;
  }

  return {
    store,
    state: fake.state,
    prisma: fake.prisma,
    category,
    async account(
      name: string,
      type: AccountType,
      balanceCents: bigint,
      status: AccountStatus = "active",
    ): Promise<string> {
      const row = await fake.prisma.account.create({
        data: {
          name,
          type,
          isAsset: type !== "loan" && type !== "credit_card",
          balanceCents,
          status,
        },
      });
      return row.id;
    },
    async balance(
      accountId: string,
      date: string,
      balanceCents: bigint,
      source = "test",
    ) {
      const asOfDate = new Date(`${date}T00:00:00.000Z`);
      await fake.prisma.balanceSnapshot.upsert({
        where: { accountId_asOfDate: { accountId, asOfDate } },
        update: { balanceCents, source },
        create: { accountId, asOfDate, balanceCents, source },
      });
    },
    async tx(input: {
      readonly accountId: string;
      readonly date: string;
      readonly amountCents: bigint;
      readonly category?: string;
      readonly merchant?: string;
      readonly isTransfer?: boolean;
      readonly isSplitParent?: boolean;
      readonly parentTransactionId?: string;
      readonly flowOverride?: FlowType;
      readonly needsReview?: boolean;
      /** A person filed it, so it teaches later suggestions. */
      readonly reviewed?: boolean;
      readonly notes?: string;
      readonly externalRefs?: Prisma.InputJsonObject;
    }): Promise<string> {
      rows += 1;
      const row = await fake.prisma.transaction.create({
        data: {
          accountId: input.accountId,
          categoryId:
            input.category === undefined
              ? null
              : await category(input.category),
          date: new Date(`${input.date}T00:00:00.000Z`),
          amountCents: input.amountCents,
          merchantName: input.merchant ?? "Example Shop",
          isTransfer: input.isTransfer ?? false,
          isSplitParent: input.isSplitParent ?? false,
          parentTransactionId: input.parentTransactionId ?? null,
          flowOverride: input.flowOverride ?? null,
          needsReview: input.needsReview ?? false,
          reviewedAt: input.reviewed === true ? now : null,
          reviewedBy: input.reviewed === true ? "workbench" : null,
          notes: input.notes ?? null,
          externalRefs: input.externalRefs ?? {},
          dedupHash: `row-${String(rows)}`,
        },
      });
      return row.id;
    },
  };
}
