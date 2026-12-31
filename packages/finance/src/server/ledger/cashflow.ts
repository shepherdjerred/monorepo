import type {
  Account as PrismaAccount,
  BalanceSnapshot as PrismaBalanceSnapshot,
} from "#generated/prisma/client.ts";
import type { CashFlowTransaction } from "@shepherdjerred/finance/engine/cashflow-sankey.ts";
import { totalFlows } from "@shepherdjerred/finance/engine/flows.ts";
import {
  computeTopMerchants,
  shiftYearMonth,
} from "@shepherdjerred/finance/engine/cashflow.ts";
import {
  absCents,
  ratioBps,
  sumCents,
  type Cents,
} from "@shepherdjerred/finance/engine/money.ts";
import {
  netWorthSeries,
  type NetWorthAccount,
  type NetWorthPoint,
} from "@shepherdjerred/finance/engine/net-worth.ts";
import { z } from "zod";
import { ACCOUNT_GROUP_META } from "@shepherdjerred/finance/server/demo-accounts.ts";
import {
  categoryMovers,
  groupByMonth,
  type LedgerFlow,
  loadLedgerFlows,
  spendingRows,
} from "./flows.ts";
import {
  CASHFLOW_PALETTE,
  centsToDollars,
  dateWindowForPeriod,
  dollarsToCents,
  formatFullDate,
  formatMonthKey,
  mapAccount,
  MONTH_SHORT,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { FinancePrismaClient } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import type {
  Account,
  AccountGroupSummary,
  CashFlowMerchant,
  CashFlowNode,
  CashFlowPeriodData,
  CashFlowPeriodId,
  HistoricalMonth,
  OverviewSnapshot,
} from "@shepherdjerred/finance/server/types.ts";

function byCentsDesc(
  a: readonly [string, Cents],
  b: readonly [string, Cents],
): number {
  return b[1] > a[1] ? 1 : b[1] < a[1] ? -1 : 0;
}

/** Older months keep their totals but skip the category comparison. */
const MONTHS_WITH_MOVERS = 13;

export function buildHistoricalMonths(
  points: readonly NetWorthPoint[],
  flows: readonly LedgerFlow[],
): readonly HistoricalMonth[] {
  const flowsByMonth = groupByMonth(flows);
  const spending = spendingRows(flows);
  return points.map((point, index) => {
    const [year = "", month = "1"] = point.month.split("-");
    const short = MONTH_SHORT[Number(month) - 1] ?? "Jan";
    const totals = totalFlows(flowsByMonth.get(point.month) ?? []);
    return {
      id: point.month,
      short,
      full: `${short} ${year}`,
      inc: centsToDollars(totals.incomeCents),
      rsu: centsToDollars(totals.equitySaleCents),
      exp: centsToDollars(totals.spendingCents),
      nw: centsToDollars(point.netWorthCents),
      assets: centsToDollars(point.assetsCents),
      debt: centsToDollars(point.debtCents),
      pin: null,
      movers:
        index >= points.length - MONTHS_WITH_MOVERS
          ? categoryMovers(
              spending,
              { first: point.month, last: point.month },
              5,
            )
          : [],
    };
  });
}

function toNetWorthAccount(row: PrismaAccount): NetWorthAccount {
  return {
    id: row.id,
    status: row.status,
    isAsset: row.isAsset,
    currentBalanceCents: row.balanceCents,
  };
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
    where: { status: "active" },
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

  const [current] = netWorthSeries({
    accounts: rows.map((row) => toNetWorthAccount(row)),
    snapshots: [],
    currentMonth: formatMonthKey(new Date(0)),
  });
  if (current === undefined) throw new Error("Net worth series is empty");

  return {
    groups,
    accounts: filtered,
    totalNetWorth: centsToDollars(current.netWorthCents),
    totalAssets: centsToDollars(current.assetsCents),
    totalDebt: centsToDollars(current.debtCents),
    totalAccounts: allAccounts.length,
    rescuedCount: allAccounts.filter((a) => a.rescued).length,
  };
}

function sumBy(
  flows: readonly LedgerFlow[],
  sign: 1n | -1n,
): readonly (readonly [string, Cents])[] {
  const sums = new Map<string, Cents>();
  for (const flow of flows) {
    sums.set(
      flow.categoryName,
      (sums.get(flow.categoryName) ?? 0n) + flow.amountCents * sign,
    );
  }
  return [...sums].filter(([, cents]) => cents > 0n).toSorted(byCentsDesc);
}

function topMerchants(
  spending: readonly CashFlowTransaction[],
): readonly CashFlowMerchant[] {
  return computeTopMerchants(spending, 8).map((merchant) => ({
    name: merchant.merchantName,
    txns: merchant.transactionCount,
    spent: centsToDollars(merchant.totalSpentCents),
  }));
}

function toNodes(
  prefix: string,
  entries: readonly (readonly [string, Cents])[],
): CashFlowNode[] {
  return entries.map(([label, cents], index) => ({
    id: `${prefix}-${String(index)}`,
    label,
    val: centsToDollars(cents),
    color: CASHFLOW_PALETTE[index % CASHFLOW_PALETTE.length] ?? "#2f6f4e",
  }));
}

function formatRate(bps: number | null): string {
  return bps === null ? "—" : `${(bps / 100).toFixed(1)}%`;
}

export async function queryCashFlow(
  prisma: FinancePrismaClient,
  period: CashFlowPeriodId,
  now: Date,
): Promise<CashFlowPeriodData> {
  const { start, end, label } = dateWindowForPeriod(period, now);
  const first = formatMonthKey(start);
  const last = formatMonthKey(end);
  // Averages need the year before the period.
  const allFlows = await loadLedgerFlows(prisma, {
    start: new Date(`${shiftYearMonth(first, -12)}-01T00:00:00.000Z`),
    end,
  });
  const flows = allFlows.filter((flow) => flow.date.slice(0, 7) >= first);
  const totals = totalFlows(flows);

  const inflows = [
    ...sumBy(
      flows.filter((flow) => flow.flow === "income"),
      1n,
    ),
    ["RSU sales", totals.equitySaleCents] as const,
  ].filter(([, cents]) => cents > 0n);
  const outflows = [
    ...sumBy(
      flows.filter((flow) => flow.flow === "spending"),
      -1n,
    ),
    ["Debt paydown", totals.debtPaymentCents] as const,
    ["Invested", totals.investmentCents] as const,
  ].filter(([, cents]) => cents > 0n);
  const leftOver =
    sumCents(inflows.map(([, cents]) => cents)) -
    sumCents(outflows.map(([, cents]) => cents));

  const sources = toNodes(
    "src",
    leftOver < 0n ? [...inflows, ["From savings", -leftOver]] : inflows,
  );
  const targets = toNodes("tgt", outflows);
  if (leftOver > 0n) {
    targets.push({
      id: "tgt-net-saved",
      label: "Left over",
      val: centsToDollars(leftOver),
      color: "#2f6f4e",
      isSave: true,
    });
  }

  return {
    period,
    label,
    incomeTotal: centsToDollars(totals.incomeCents),
    rsuTotal: centsToDollars(totals.equitySaleCents),
    expenseTotal: centsToDollars(totals.spendingCents),
    debtPaid: centsToDollars(totals.debtPaymentCents),
    invested: centsToDollars(totals.investmentCents),
    netSaved: centsToDollars(totals.savedCents),
    rate: formatRate(totals.savingsRateBps),
    rateWithRsu: formatRate(totals.savingsRateWithEquityBps),
    sources,
    targets,
    cats: categoryMovers(spendingRows(allFlows), { first, last }),
    merchants: topMerchants(spendingRows(flows)),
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
      readonly totalAccounts: number;
      readonly rescuedCount: number;
    };
  },
): Promise<OverviewSnapshot> {
  const [pendingReviewCount, snapshots, accounts, flows] = await Promise.all([
    prisma.transaction.count({
      where: {
        isHidden: false,
        parentTransactionId: null,
        needsReview: true,
      },
    }),
    queryMonthlyClosingSnapshots(prisma),
    prisma.account.findMany(),
    loadLedgerFlows(prisma),
  ]);

  const points = netWorthSeries({
    accounts: accounts.map((row) => toNetWorthAccount(row)),
    snapshots: snapshots.map((row) => ({
      accountId: row.accountId,
      date: formatFullDate(row.asOfDate),
      balanceCents: row.balanceCents,
    })),
    currentMonth: formatMonthKey(deps.now),
  });
  const months = buildHistoricalMonths(points, flows);
  const netWorth = months.at(-1)?.nw;
  if (netWorth === undefined) throw new Error("Net worth series is empty");
  const prevMonthNw = months.at(-2)?.nw ?? netWorth;
  const netWorthDelta30d = centsToDollars(
    dollarsToCents(netWorth) - dollarsToCents(prevMonthNw),
  );
  const deltaBps = ratioBps(
    dollarsToCents(netWorthDelta30d),
    absCents(dollarsToCents(prevMonthNw === 0 ? 1 : prevMonthNw)),
  );
  const deltaPct = `${deltaBps >= 0 ? "+" : ""}${(deltaBps / 100).toFixed(1)}%`;
  const daysInMonth = new Date(
    Date.UTC(deps.now.getUTCFullYear(), deps.now.getUTCMonth() + 1, 0),
  ).getUTCDate();

  return {
    asOfDate: `${MONTH_SHORT[deps.now.getUTCMonth()] ?? "Dec"} ${String(deps.now.getUTCDate())}, ${String(deps.now.getUTCFullYear())}`,
    netWorth,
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
