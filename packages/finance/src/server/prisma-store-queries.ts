import type { RecurringCadence as PrismaRecurringCadence } from "#generated/prisma/client.ts";
import { absCents, type Cents } from "@shepherdjerred/finance/engine/money.ts";
import {
  asJsonRecord,
  centsToDollars,
  formatMonthKey,
  formatRelativeSync,
  formatShortDate,
  mapAccount,
  mapConnectorClass,
  mapFlexBucket,
  mapTransaction,
} from "./prisma-store-mappers.ts";
import {
  TX_INCLUDE,
  type FinancePrismaClient,
  type PrismaRecurringWithRelations,
  type PrismaTransactionWhereInput,
  type PrismaTransactionWithRelations,
} from "./prisma-store-types.ts";
import type {
  BudgetCategory,
  ConnectorRow,
  ConnectorTier,
  ImapProvider,
  RecurringSubscription,
  RecurringUpcoming,
  Transaction,
  TransactionListFilter,
} from "./types.ts";

function cadenceToMonthlyCents(
  amountCents: Cents,
  cadence: PrismaRecurringCadence,
): Cents {
  const abs = absCents(amountCents);
  switch (cadence) {
    case "weekly":
      return (abs * 52n) / 12n;
    case "biweekly":
      return (abs * 26n) / 12n;
    case "monthly":
      return abs;
    case "quarterly":
      return abs / 3n;
    case "annual":
      return abs / 12n;
  }
}

function computeHikeLabel(
  expectedCents: Cents,
  lastCents: Cents | null,
): string | null {
  if (lastCents === null) return null;
  const expectedAbs = absCents(expectedCents);
  const lastAbs = absCents(lastCents);
  if (expectedAbs <= lastAbs) return null;
  return `$${centsToDollars(lastAbs).toFixed(2)} → $${centsToDollars(expectedAbs).toFixed(2)}`;
}

function isDueWithin14Days(dueDate: Date | null, now: Date): boolean {
  if (dueDate === null) return false;
  const days = Math.ceil((dueDate.getTime() - now.getTime()) / 86_400_000);
  return days >= 0 && days <= 14;
}

function buildUpcomingItem(
  row: PrismaRecurringWithRelations,
  accountName: string,
  next14: boolean,
  hikeLabel: string | null,
): RecurringUpcoming {
  return {
    id: row.id,
    due: row.nextDueDate === null ? "TBD" : formatShortDate(row.nextDueDate),
    merchant: row.merchant?.name ?? row.name,
    account: accountName,
    cadence: row.cadence,
    amount: centsToDollars(row.expectedAmountCents),
    kind: row.category?.name ?? "Recurring",
    next14,
    ...(hikeLabel === null ? {} : { hike: hikeLabel }),
    note: row.isAutoDetected ? "Auto-detected series" : "User-defined series",
  };
}

function mapRecurringRow(row: PrismaRecurringWithRelations, now: Date) {
  const monthlyCents = cadenceToMonthlyCents(
    row.expectedAmountCents,
    row.cadence,
  );
  const next14 = isDueWithin14Days(row.nextDueDate, now);
  const hikeLabel = computeHikeLabel(
    row.expectedAmountCents,
    row.lastAmountCents,
  );
  const accountName = row.account?.name ?? "Unlinked";
  const upcoming = buildUpcomingItem(row, accountName, next14, hikeLabel);

  if (row.expectedAmountCents >= 0n) {
    return {
      upcoming,
      subscription: null,
      monthlyCents: 0n,
      upcoming14dCents: 0n,
    };
  }

  const prevCents =
    row.lastAmountCents === null
      ? monthlyCents
      : cadenceToMonthlyCents(row.lastAmountCents, row.cadence);
  const subscription: RecurringSubscription = {
    id: row.id,
    name: row.name,
    account: accountName,
    monthly: centsToDollars(monthlyCents),
    prev: centsToDollars(prevCents),
    hike: hikeLabel,
    cadence: row.cadence,
    note: row.category?.name ?? "Subscription",
  };
  return {
    upcoming,
    subscription,
    monthlyCents,
    upcoming14dCents: next14 ? absCents(row.expectedAmountCents) : 0n,
  };
}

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
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const monthStart = new Date(Date.UTC(y, m, 1));
  const monthEnd = new Date(Date.UTC(y, m + 1, 0, 23, 59, 59, 999));

  const [categories, monthTxs] = await Promise.all([
    prisma.category.findMany({
      where: { type: "expense", isHidden: false },
      include: { budgetAllocations: { where: { month } } },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.transaction.findMany({
      where: {
        isHidden: false,
        isTransfer: false,
        parentTransactionId: null,
        date: { gte: monthStart, lte: monthEnd },
      },
    }),
  ]);

  const spentByCategory = new Map<string, Cents>();
  for (const tx of monthTxs) {
    if (tx.categoryId === null || tx.amountCents >= 0n) continue;
    spentByCategory.set(
      tx.categoryId,
      (spentByCategory.get(tx.categoryId) ?? 0n) + absCents(tx.amountCents),
    );
  }

  let totalSpentCents = 0n;
  let totalBudgetCents = 0n;
  const budgetCategories: BudgetCategory[] = categories.map((cat) => {
    const alloc = cat.budgetAllocations?.[0];
    const spentCents = spentByCategory.get(cat.id) ?? 0n;
    const plannedCents = alloc?.plannedCents ?? 0n;
    totalSpentCents += spentCents;
    totalBudgetCents += plannedCents;
    return {
      id: cat.id,
      name: cat.name,
      bucket: mapFlexBucket(cat.flexBucket),
      spent: centsToDollars(spentCents),
      budget: centsToDollars(plannedCents),
      rollover: centsToDollars(alloc?.rolloverAdjustmentCents ?? 0n),
      note: alloc?.notes ?? "",
    };
  });

  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return {
    categories: budgetCategories,
    totalSpent: centsToDollars(totalSpentCents),
    totalBudget: centsToDollars(totalBudgetCents),
    dayOfMonth: now.getUTCDate(),
    daysInMonth,
  };
}

export async function queryRecurring(
  prisma: FinancePrismaClient,
  now: Date,
): Promise<{
  readonly upcoming: readonly RecurringUpcoming[];
  readonly subscriptions: readonly RecurringSubscription[];
  readonly monthlyFixedTotal: number;
  readonly activeSubsMonthly: number;
  readonly upcomingNext14d: number;
  readonly priceHikeAlerts: number;
}> {
  const rows = await prisma.recurringSeries.findMany({
    where: { isActive: true },
    include: { account: true, category: true, merchant: true },
    orderBy: { nextDueDate: "asc" },
  });

  const upcoming: RecurringUpcoming[] = [];
  const subscriptions: RecurringSubscription[] = [];
  let monthlyFixedCents = 0n;
  let upcoming14dCents = 0n;

  for (const row of rows) {
    const mapped = mapRecurringRow(row, now);
    upcoming.push(mapped.upcoming);
    if (mapped.subscription !== null) {
      subscriptions.push(mapped.subscription);
      monthlyFixedCents += mapped.monthlyCents;
      upcoming14dCents += mapped.upcoming14dCents;
    }
  }

  return {
    upcoming,
    subscriptions,
    monthlyFixedTotal: centsToDollars(monthlyFixedCents),
    activeSubsMonthly: centsToDollars(monthlyFixedCents),
    upcomingNext14d: centsToDollars(upcoming14dCents),
    priceHikeAlerts: subscriptions.filter((s) => s.hike !== null).length,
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
    prisma.account.findMany({ where: { isArchived: false } }),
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
