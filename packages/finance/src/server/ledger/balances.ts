/** Month-end balances: the one source for every net worth figure. */

import type { Account as PrismaAccount } from "#generated/prisma/client.ts";
import {
  monthlyBalances,
  type MonthlyBalances,
  type NetWorthAccount,
} from "@shepherdjerred/finance/engine/net-worth.ts";
import {
  formatFullDate,
  formatMonthKey,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaClient,
  PrismaAccountWithConnection,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { z } from "zod";

const BigIntSchema = z
  .union([z.bigint(), z.string(), z.number()])
  .transform((v) => (typeof v === "bigint" ? v : BigInt(v)));
const DateSchema = z
  .union([z.date(), z.string()])
  .transform((v) => (v instanceof Date ? v : new Date(v)));

const ClosingSnapshotSchema = z.object({
  accountId: z.string(),
  asOfDate: DateSchema,
  balanceCents: BigIntSchema,
  source: z.string(),
});
export type ClosingSnapshot = z.infer<typeof ClosingSnapshotSchema>;

async function queryMonthlyClosingSnapshots(
  prisma: FinancePrismaClient,
): Promise<readonly ClosingSnapshot[]> {
  if (typeof prisma.$queryRaw === "function") {
    const rawResult = await prisma.$queryRaw`
      SELECT DISTINCT ON ("account_id", date_trunc('month', "as_of_date"))
        "account_id" AS "accountId",
        "as_of_date" AS "asOfDate",
        "balance_cents" AS "balanceCents",
        "source"
      FROM "balance_snapshots"
      ORDER BY "account_id", date_trunc('month', "as_of_date"), "as_of_date" DESC, "created_at" DESC
    `;
    return z.array(ClosingSnapshotSchema).parse(rawResult);
  }
  return prisma.balanceSnapshot.findMany({ orderBy: { asOfDate: "asc" } });
}

function toNetWorthAccount(row: PrismaAccount): NetWorthAccount {
  return {
    id: row.id,
    status: row.status,
    isAsset: row.isAsset,
    currentBalanceCents: row.balanceCents,
  };
}

export type BalanceHistory = {
  readonly accounts: readonly PrismaAccountWithConnection[];
  /** The first month with a balance through the current one. */
  readonly months: readonly MonthlyBalances[];
  readonly snapshots: readonly ClosingSnapshot[];
};

export async function loadBalanceHistory(
  prisma: FinancePrismaClient,
  today: Date,
): Promise<BalanceHistory> {
  const [accounts, snapshots] = await Promise.all([
    prisma.account.findMany({
      include: { connection: true },
      orderBy: { name: "asc" },
    }),
    queryMonthlyClosingSnapshots(prisma),
  ]);
  return {
    accounts,
    snapshots,
    months: monthlyBalances({
      accounts: accounts.map((row) => toNetWorthAccount(row)),
      snapshots: snapshots.map((row) => ({
        accountId: row.accountId,
        date: formatFullDate(row.asOfDate),
        balanceCents: row.balanceCents,
      })),
      currentMonth: formatMonthKey(today),
    }),
  };
}
