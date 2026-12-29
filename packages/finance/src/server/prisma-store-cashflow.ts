import type { BalanceSnapshot as PrismaBalanceSnapshot } from "#generated/prisma/client.ts";
import {
  absCents,
  ratioBps,
  sumCents,
  type Cents,
} from "@shepherdjerred/finance/engine/money.ts";
import { z } from "zod";
import { ACCOUNT_GROUP_META } from "./demo-accounts.ts";
import {
  CASHFLOW_PALETTE,
  centsToDollars,
  dateWindowForPeriod,
  dollarsToCents,
  formatMonthKey,
  mapAccount,
  MONTH_SHORT,
} from "./prisma-store-mappers.ts";
import type { FinancePrismaClient } from "./prisma-store-types.ts";
import type {
  Account,
  AccountGroupSummary,
  CashFlowMerchant,
  CashFlowNode,
  CashFlowPeriodData,
  CashFlowPeriodId,
  CategoryMover,
  HistoricalMonth,
  OverviewSnapshot,
} from "./types.ts";

function byCentsDesc(
  a: readonly [string, Cents],
  b: readonly [string, Cents],
): number {
  return b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0;
}

export function buildHistoricalMonths(
  snapshots: readonly PrismaBalanceSnapshot[],
  currentNetWorth: number,
  now: Date,
): readonly HistoricalMonth[] {
  const latestByAccountMonth = new Map<string, PrismaBalanceSnapshot>();
  for (const snap of snapshots) {
    const monthKey = formatMonthKey(snap.asOfDate);
    const dedupKey = `${snap.accountId}:${monthKey}`;
    const existing = latestByAccountMonth.get(dedupKey);
    if (
      existing === undefined ||
      snap.asOfDate.getTime() > existing.asOfDate.getTime() ||
      (snap.asOfDate.getTime() === existing.asOfDate.getTime() &&
        snap.createdAt.getTime() > existing.createdAt.getTime())
    ) {
      latestByAccountMonth.set(dedupKey, snap);
    }
  }
  const byMonth = new Map<string, Cents>();
  for (const snap of latestByAccountMonth.values()) {
    const key = formatMonthKey(snap.asOfDate);
    byMonth.set(key, (byMonth.get(key) ?? 0n) + snap.balanceCents);
  }
  if (byMonth.size === 0) {
    const short = MONTH_SHORT[now.getUTCMonth()] ?? "Dec";
    return [
      {
        id: formatMonthKey(now),
        short,
        full: `${short} ${String(now.getUTCFullYear())}`,
        inc: 0,
        rsu: 0,
        exp: 0,
        nw: currentNetWorth,
        assets: Math.max(0, currentNetWorth),
        debt: Math.max(0, -currentNetWorth),
        pin: null,
        movers: [],
      },
    ];
  }
  return [...byMonth.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([monthKey, totalCents]) => {
      const [yearStr, monthStr] = monthKey.split("-");
      const monthIdx = Math.max(0, Number(monthStr ?? "1") - 1);
      const short = MONTH_SHORT[monthIdx] ?? "Jan";
      const nw = centsToDollars(totalCents);
      return {
        id: monthKey,
        short,
        full: `${short} ${yearStr ?? ""}`.trim(),
        inc: 0,
        rsu: 0,
        exp: 0,
        nw,
        assets: Math.max(0, nw),
        debt: Math.max(0, -nw),
        pin: null,
        movers: [],
      };
    });
}

export async function queryAccountsList(
  prisma: FinancePrismaClient,
  filter?: { readonly rescuedOnly?: boolean | undefined },
): Promise<{
  readonly groups: readonly AccountGroupSummary[];
  readonly accounts: readonly Account[];
  readonly totalNetWorth: number;
  readonly totalAssets: number;
  readonly totalDebt: number;
  readonly totalAccounts: number;
  readonly rescuedCount: number;
}> {
  const rows = await prisma.account.findMany({
    where: { isArchived: false },
    include: { connection: true },
    orderBy: { name: "asc" },
  });
  const allAccounts = rows.map((row) => mapAccount(row));
  const filtered =
    filter?.rescuedOnly === true
      ? allAccounts.filter((a) => a.rescued)
      : allAccounts;

  const groups: AccountGroupSummary[] = [];
  for (const meta of ACCOUNT_GROUP_META) {
    const groupAccts = filtered.filter((a) => a.group === meta.id);
    if (groupAccts.length === 0) continue;
    const totalCents = sumCents(
      groupAccts.map((a) => dollarsToCents(a.balance)),
    );
    groups.push({
      id: meta.id,
      label: meta.label,
      total: centsToDollars(totalCents),
      accounts: groupAccts,
    });
  }

  const totalAssetsCents = sumCents(
    allAccounts
      .filter((a) => a.balance > 0)
      .map((a) => dollarsToCents(a.balance)),
  );
  const totalDebtCents = sumCents(
    allAccounts
      .filter((a) => a.balance < 0)
      .map((a) => absCents(dollarsToCents(a.balance))),
  );

  return {
    groups,
    accounts: filtered,
    totalNetWorth: centsToDollars(totalAssetsCents - totalDebtCents),
    totalAssets: centsToDollars(totalAssetsCents),
    totalDebt: centsToDollars(totalDebtCents),
    totalAccounts: allAccounts.length,
    rescuedCount: allAccounts.filter((a) => a.rescued).length,
  };
}

export async function queryCashFlow(
  prisma: FinancePrismaClient,
  period: CashFlowPeriodId,
  now: Date,
): Promise<CashFlowPeriodData> {
  const { start, end, label } = dateWindowForPeriod(period, now);
  const rows = await prisma.transaction.findMany({
    where: {
      isHidden: false,
      isTransfer: false,
      parentTransactionId: null,
      date: { gte: start, lte: end },
    },
    include: { category: true },
  });

  let incomeCents = 0n;
  let expenseCents = 0n;
  const incomeByCat = new Map<string, Cents>();
  const expenseByCat = new Map<string, Cents>();
  const merchantAgg = new Map<string, { txns: number; spentCents: Cents }>();

  for (const row of rows) {
    const catName = row.category?.name ?? "Uncategorized";
    if (row.amountCents > 0n) {
      incomeCents += row.amountCents;
      incomeByCat.set(
        catName,
        (incomeByCat.get(catName) ?? 0n) + row.amountCents,
      );
    } else if (row.amountCents < 0n) {
      const abs = absCents(row.amountCents);
      expenseCents += abs;
      expenseByCat.set(catName, (expenseByCat.get(catName) ?? 0n) + abs);
      const cur = merchantAgg.get(row.merchantName) ?? {
        txns: 0,
        spentCents: 0n,
      };
      merchantAgg.set(row.merchantName, {
        txns: cur.txns + 1,
        spentCents: cur.spentCents + abs,
      });
    }
  }

  const netSavedCents = incomeCents - expenseCents;

  const sources: CashFlowNode[] = [...incomeByCat.entries()]
    .toSorted(byCentsDesc)
    .map(([name, cents], idx) => ({
      id: `src-${String(idx)}`,
      label: name,
      val: centsToDollars(cents),
      color: CASHFLOW_PALETTE[idx % CASHFLOW_PALETTE.length] ?? "#2f6f4e",
    }));

  const targets: CashFlowNode[] = [...expenseByCat.entries()]
    .toSorted(byCentsDesc)
    .map(([name, cents], idx) => ({
      id: `tgt-${String(idx)}`,
      label: name,
      val: centsToDollars(cents),
      color: CASHFLOW_PALETTE[idx % CASHFLOW_PALETTE.length] ?? "#4f7cac",
    }));
  if (netSavedCents > 0n) {
    targets.push({
      id: "tgt-net-saved",
      label: "Net Savings",
      val: centsToDollars(netSavedCents),
      color: "#2f6f4e",
      isSave: true,
    });
  }

  const cats: CategoryMover[] = [...expenseByCat.entries()]
    .toSorted(byCentsDesc)
    .slice(0, 8)
    .map(([name, cents]) => {
      const val = centsToDollars(cents);
      return { name, actual: val, avg: val };
    });

  const merchants: CashFlowMerchant[] = [...merchantAgg.entries()]
    .toSorted((a, b) =>
      b[1].spentCents > a[1].spentCents
        ? 1
        : b[1].spentCents < a[1].spentCents
          ? -1
          : 0,
    )
    .slice(0, 8)
    .map(([name, agg]) => ({
      name,
      txns: agg.txns,
      spent: centsToDollars(agg.spentCents),
    }));

  return {
    period,
    label,
    incomeTotal: centsToDollars(incomeCents),
    expenseTotal: centsToDollars(expenseCents),
    netSaved: centsToDollars(netSavedCents),
    rate: `${(ratioBps(netSavedCents, incomeCents) / 100).toFixed(1)}%`,
    sources,
    targets,
    cats,
    merchants,
  };
}

const BigIntSchema = z
  .union([z.bigint(), z.string(), z.number()])
  .transform((v) => (typeof v === "bigint" ? v : BigInt(v)));
const DateSchema = z
  .union([z.date(), z.string()])
  .transform((v) => (v instanceof Date ? v : new Date(v)));

const RawBalanceSnapshotRowSchema = z.object({
  id: z.string(),
  accountId: z.string(),
  asOfDate: DateSchema,
  balanceCents: BigIntSchema,
  availableCents: BigIntSchema.nullish().transform((v) => v ?? null),
  source: z.string(),
  createdAt: DateSchema,
});

async function queryMonthlyClosingSnapshots(
  prisma: FinancePrismaClient,
): Promise<readonly PrismaBalanceSnapshot[]> {
  if (typeof prisma.$queryRaw === "function") {
    const rawResult = await prisma.$queryRaw`
      SELECT DISTINCT ON ("account_id", date_trunc('month', "as_of_date"))
        "id",
        "account_id" AS "accountId",
        "as_of_date" AS "asOfDate",
        "balance_cents" AS "balanceCents",
        "available_cents" AS "availableCents",
        "source",
        "created_at" AS "createdAt"
      FROM "balance_snapshots"
      ORDER BY "account_id", date_trunc('month', "as_of_date"), "as_of_date" DESC, "created_at" DESC
    `;
    return z.array(RawBalanceSnapshotRowSchema).parse(rawResult);
  }
  return prisma.balanceSnapshot.findMany({ orderBy: { asOfDate: "asc" } });
}

export async function queryOverviewSnapshot(
  prisma: FinancePrismaClient,
  deps: {
    readonly now: Date;
    readonly canUndo: boolean;
    readonly totalSpent: number;
    readonly totalBudget: number;
    readonly cashFlow: CashFlowPeriodData;
    readonly accountsResult: {
      readonly totalNetWorth: number;
      readonly totalAccounts: number;
      readonly rescuedCount: number;
    };
  },
): Promise<OverviewSnapshot> {
  const [pendingReviewCount, snapshots] = await Promise.all([
    prisma.transaction.count({
      where: {
        isHidden: false,
        parentTransactionId: null,
        needsReview: true,
      },
    }),
    queryMonthlyClosingSnapshots(prisma),
  ]);

  const months = buildHistoricalMonths(
    snapshots,
    deps.accountsResult.totalNetWorth,
    deps.now,
  );
  const prevMonthNw =
    months.length >= 2
      ? (months.at(-2)?.nw ?? deps.accountsResult.totalNetWorth)
      : deps.accountsResult.totalNetWorth;
  const netWorthDelta30d = deps.accountsResult.totalNetWorth - prevMonthNw;
  const deltaBps = ratioBps(
    dollarsToCents(netWorthDelta30d),
    dollarsToCents(prevMonthNw === 0 ? 1 : prevMonthNw),
  );
  const deltaPct = `${deltaBps >= 0 ? "+" : ""}${(deltaBps / 100).toFixed(1)}%`;
  const daysInMonth = new Date(
    Date.UTC(deps.now.getUTCFullYear(), deps.now.getUTCMonth() + 1, 0),
  ).getUTCDate();

  return {
    asOfDate: `${MONTH_SHORT[deps.now.getUTCMonth()] ?? "Dec"} ${String(deps.now.getUTCDate())}, ${String(deps.now.getUTCFullYear())}`,
    netWorth: deps.accountsResult.totalNetWorth,
    netWorthDelta30d,
    netWorthDeltaPct: deltaPct,
    decCashFlowNet: deps.cashFlow.netSaved,
    decSavingsRate: deps.cashFlow.rate,
    totalBudgetSpent: deps.totalSpent,
    totalBudgetTarget: deps.totalBudget,
    dayOfMonth: deps.now.getUTCDate(),
    daysInMonth,
    pendingReviewCount,
    totalAccounts: deps.accountsResult.totalAccounts,
    syncedAccounts: deps.accountsResult.totalAccounts,
    rescuedAccounts: deps.accountsResult.rescuedCount,
    months,
    canUndo: deps.canUndo,
  };
}
