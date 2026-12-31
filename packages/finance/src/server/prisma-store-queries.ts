import { totalFlows } from "@shepherdjerred/finance/engine/flows.ts";
import {
  computeMonthlyBudget,
  daysInMonth,
} from "@shepherdjerred/finance/engine/budget.ts";
import {
  computeCategoryTrailingAverages,
  shiftYearMonth,
} from "@shepherdjerred/finance/engine/cashflow.ts";
import { maxCents } from "@shepherdjerred/finance/engine/money.ts";
import { loadLedgerFlows, spendingRows } from "./ledger/flows.ts";
import {
  asJsonRecord,
  centsToDollars,
  formatFullDate,
  formatMonthKey,
  formatRelativeSync,
  mapAccount,
  mapConnectorClass,
  mapFlexBucket,
  mapTransaction,
} from "./prisma-store-mappers.ts";
import {
  TX_INCLUDE,
  type FinancePrismaClient,
  type PrismaTransactionWhereInput,
  type PrismaTransactionWithRelations,
} from "./prisma-store-types.ts";
import type {
  BudgetCategory,
  ConnectorRow,
  ConnectorTier,
  ImapProvider,
  Transaction,
  TransactionListFilter,
} from "./types.ts";

export async function queryBudgets(
  prisma: FinancePrismaClient,
  now: Date,
): Promise<{
  readonly categories: readonly BudgetCategory[];
  readonly totalSpent: number;
  readonly totalBudget: number;
  readonly dayOfMonth: number;
  readonly daysInMonth: number;
}> {
  const month = formatMonthKey(now);
  const [categories, flows] = await Promise.all([
    prisma.category.findMany({
      where: { type: "expense", isHidden: false },
      include: { budgetAllocations: { where: { month } } },
      orderBy: { sortOrder: "asc" },
    }),
    loadLedgerFlows(prisma, {
      start: new Date(`${shiftYearMonth(month, -12)}-01T00:00:00.000Z`),
      end: now,
    }),
  ]);
  const spending = spendingRows(flows);
  const averages = new Map(
    computeCategoryTrailingAverages(spending, month).map((line) => [
      line.categoryId,
      line.avg6mCents,
    ]),
  );
  const result = computeMonthlyBudget({
    month,
    categories,
    allocations: categories.flatMap((cat) => cat.budgetAllocations ?? []),
    transactions: spending,
    asOfDate: formatFullDate(now),
  });

  const budgetCategories = categories.map((cat, index): BudgetCategory => {
    const line = result.categories[index];
    if (line?.categoryId !== cat.id) {
      throw new Error(`Budget line missing for category ${cat.id}`);
    }
    const allocation = cat.budgetAllocations?.[0];
    return {
      id: cat.id,
      name: cat.name,
      bucket: mapFlexBucket(cat.flexBucket),
      spent: centsToDollars(line.actualCents),
      budget:
        allocation === undefined
          ? null
          : centsToDollars(allocation.plannedCents),
      suggested: Math.round(
        centsToDollars(maxCents(averages.get(cat.id) ?? 0n, 0n)),
      ),
      rollover: centsToDollars(line.rolloverAdjustmentCents),
      note: allocation?.notes ?? "",
    };
  });

  return {
    categories: budgetCategories,
    // Includes spending with no category, so it matches cash flow.
    totalSpent: centsToDollars(
      totalFlows(flows.filter((flow) => flow.date.startsWith(month)))
        .spendingCents,
    ),
    totalBudget: centsToDollars(result.expensePlannedCents),
    dayOfMonth: now.getUTCDate(),
    daysInMonth: daysInMonth(month),
  };
}

export async function querySyncStatus(prisma: FinancePrismaClient): Promise<{
  readonly tiers: readonly ConnectorTier[];
  readonly imapProviders: readonly ImapProvider[];
  readonly syncedCount: number;
  readonly totalAccounts: number;
  readonly rescuedCount: number;
}> {
  const [connections, accounts] = await Promise.all([
    prisma.syncConnection.findMany({
      include: { accounts: true, driftEvents: true },
      orderBy: { provider: "asc" },
    }),
    prisma.account.findMany({ where: { status: "active" } }),
  ]);

  const rows: ConnectorRow[] = connections.map((conn) => {
    const { cls, clsLabel } = mapConnectorClass(conn.provider);
    const linkedAccounts = conn.accounts ?? [];
    const driftEvents = conn.driftEvents ?? [];
    const accountNames = linkedAccounts.map((a) => a.name).join(", ");
    const covers =
      accountNames.length > 0
        ? accountNames
        : (conn.institutionName ?? conn.provider);
    return {
      id: conn.id,
      name: conn.displayName,
      covers,
      count: linkedAccounts.length,
      status: conn.status === "active" ? "Healthy" : conn.status,
      lastSync: formatRelativeSync(conn.lastSyncedAt),
      cls,
      clsLabel,
      logs:
        driftEvents.length > 0
          ? driftEvents.slice(0, 5).map((ev) => ev.message)
          : [`${conn.displayName} status: ${conn.status}`],
    };
  });

  const mappedAccounts = accounts.map((a) => mapAccount(a));
  return {
    tiers:
      rows.length === 0
        ? []
        : [{ tier: "Connected Financial Sync Adapters", rows }],
    imapProviders: [],
    syncedCount: mappedAccounts.length,
    totalAccounts: mappedAccounts.length,
    rescuedCount: mappedAccounts.filter((a) => a.rescued).length,
  };
}

const STATUS_WHERE: Record<
  NonNullable<TransactionListFilter["status"]>,
  PrismaTransactionWhereInput
> = {
  all: {},
  review: { needsReview: true },
  auto: { needsReview: false },
  approved: { needsReview: false, reviewedAt: { not: null } },
  splits: { isSplitParent: true },
  enriched: {
    OR: [
      { enrichments: { some: {} } },
      { externalRefs: { path: ["sourceTruth"], equals: true } },
    ],
  },
};

function resolveRowConfidence(row: PrismaTransactionWithRelations): number {
  const bps = row.enrichments?.[0]?.confidenceBps;
  if (bps !== null && bps !== undefined) return bps / 10_000;
  const val = asJsonRecord(row.externalRefs)["confidence"];
  return typeof val === "number" && Number.isFinite(val) ? val : 0.9;
}

function buildCategoryWhere(
  category: string | undefined,
): PrismaTransactionWhereInput {
  if (category === undefined || category === "all") return {};
  return category === "Uncategorized"
    ? { categoryId: null }
    : { category: { name: category } };
}

function buildSearchWhere(search: string): PrismaTransactionWhereInput | null {
  if (search.length === 0) return null;
  const ci = { contains: search, mode: "insensitive" } as const;
  return {
    OR: [
      { merchantName: ci },
      { originalStatement: ci },
      { notes: ci },
      { category: { name: ci } },
      { account: { name: ci } },
    ],
  };
}

function buildTransactionListWhere(
  filter?: TransactionListFilter,
): PrismaTransactionWhereInput {
  const statusClause = STATUS_WHERE[filter?.status ?? "all"];
  const searchClause = buildSearchWhere(filter?.search?.trim() ?? "");
  const acct = filter?.accountId;
  const andClauses: PrismaTransactionWhereInput[] = [];
  if (Object.keys(statusClause).length > 0) andClauses.push(statusClause);
  if (searchClause !== null) andClauses.push(searchClause);
  return {
    isHidden: false,
    parentTransactionId: null,
    ...(acct !== undefined && acct !== "all" ? { accountId: acct } : {}),
    ...buildCategoryWhere(filter?.category),
    ...(andClauses.length > 0 ? { AND: andClauses } : {}),
  };
}

export async function queryTransactionsList(
  prisma: FinancePrismaClient,
  canUndo: boolean,
  filter?: TransactionListFilter,
): Promise<{
  readonly transactions: readonly Transaction[];
  readonly pendingReviewCount: number;
  readonly highConfidencePendingCount: number;
  readonly categories: readonly string[];
  readonly canUndo: boolean;
}> {
  const take = Math.min(Math.max(filter?.limit ?? 200, 1), 500);
  const [rows, pendingRows, categoryRows] = await Promise.all([
    prisma.transaction.findMany({
      where: buildTransactionListWhere(filter),
      include: TX_INCLUDE,
      orderBy: [{ date: "desc" }, { createdAt: "desc" }],
      take,
    }),
    prisma.transaction.findMany({
      where: { isHidden: false, parentTransactionId: null, needsReview: true },
      include: { enrichments: true },
    }),
    prisma.category.findMany({
      where: { isHidden: false },
      orderBy: { sortOrder: "asc" },
    }),
  ]);
  return {
    transactions: rows.map((row) => mapTransaction(row)),
    pendingReviewCount: pendingRows.length,
    highConfidencePendingCount: pendingRows.filter(
      (r) => resolveRowConfidence(r) >= 0.95,
    ).length,
    categories: [...new Set(categoryRows.map((c) => c.name))].toSorted(),
    canUndo,
  };
}
