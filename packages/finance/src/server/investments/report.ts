import { performance } from "@shepherdjerred/finance/engine/investments/performance.ts";
import { ESTIMATED_SOURCE } from "@shepherdjerred/finance/server/ledger/estimates.ts";
import { ledgerDay } from "@shepherdjerred/finance/server/ledger/date.ts";
import { LIVE_BALANCE_DAYS } from "@shepherdjerred/finance/server/ledger/source-health.ts";
import {
  formatFullDate,
  centsToDollars,
  asJsonRecord,
  readStringField,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaClient,
  PrismaAccountWithConnection,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { positionsAsOf } from "./holdings.ts";

async function portfolio(
  db: FinancePrismaClient,
  account: PrismaAccountWithConnection,
  today: Date,
) {
  const accountId = account.id;
  const asOf = positionsAsOf(account.externalRefs);
  const asOfDate = asOf === null ? null : ledgerDay(asOf);
  const [balances, activity, records] = await Promise.all([
    db.balanceSnapshot.findMany({
      where: { accountId },
      orderBy: { asOfDate: "asc" },
    }),
    db.transaction.findMany({
      where: {
        accountId,
        isHidden: false,
        isSplitParent: false,
        date: { lte: today },
      },
      include: { category: true },
    }),
    asOfDate === null
      ? []
      : db.holding.findMany({
          where: { accountId, asOfDate },
          include: {
            security: { include: { prices: { where: { asOfDate } } } },
          },
        }),
  ]);
  const points = performance(
    balances
      .filter((b) => b.source !== ESTIMATED_SOURCE && b.asOfDate <= today)
      .map((b) => ({
        date: formatFullDate(b.asOfDate),
        cents: b.balanceCents,
      })),
    activity
      .filter((a) => !a.pending)
      .map((a) => ({
        date: formatFullDate(a.date),
        cents: a.amountCents,
        memo: a.merchantName + " " + (a.originalStatement ?? ""),
        category: a.category?.name ?? "",
        kind: readStringField(
          asJsonRecord(a.externalRefs),
          "activityType",
          "",
        ).toUpperCase(),
      })),
    formatFullDate(today),
  );
  const positions = records
    .map((row) => {
      const price = row.security.prices[0];
      return {
        ticker: row.security.ticker,
        name: row.security.name,
        shares: Number(row.quantity.toString()),
        price: price === undefined ? null : centsToDollars(price.priceCents),
        basis:
          row.costBasisCents === null
            ? null
            : centsToDollars(row.costBasisCents),
        value: centsToDollars(row.marketValueCents),
      };
    })
    .toSorted((a, b) => b.value - a.value);
  const old = (day: Date) =>
    today.getTime() - day.getTime() > LIVE_BALANCE_DAYS * 86_400_000;
  const synced =
    account.lastSyncedAt === null ? null : ledgerDay(account.lastSyncedAt);
  return {
    id: accountId,
    name: account.name,
    institution: account.institutionName,
    retirement: account.type === "retirement",
    stale:
      account.connection?.status !== "active" ||
      synced === null ||
      old(synced) ||
      (asOfDate !== null && old(asOfDate)),
    asOf: asOfDate === null ? null : formatFullDate(asOfDate),
    balanceAsOf: synced === null ? null : formatFullDate(synced),
    balance: centsToDollars(account.balanceCents),
    positions,
    points,
  };
}

export function createInvestments(db: FinancePrismaClient, today: () => Date) {
  return {
    async get() {
      const day = today();
      const accounts = await db.account.findMany({
        where: { status: "active" },
        include: { connection: true },
      });
      const active = accounts.filter(
        (a) =>
          (a.type === "investment" || a.type === "retirement") &&
          a.currency === "USD",
      );
      const details = await Promise.all(
        active.map((a) => portfolio(db, a, day)),
      );
      return {
        today: formatFullDate(day),
        accounts: details.toSorted((a, b) => b.balance - a.balance),
      };
    },
  };
}
export type Investments = ReturnType<typeof createInvestments>;
export type InvestmentReport = Awaited<ReturnType<Investments["get"]>>;
