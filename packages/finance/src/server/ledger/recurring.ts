import type { RecurringCadence as PrismaRecurringCadence } from "#generated/prisma/client.ts";
import { shiftYearMonth } from "@shepherdjerred/finance/engine/cashflow.ts";
import { absCents, type Cents } from "@shepherdjerred/finance/engine/money.ts";
import {
  detectPriceChanges,
  detectRecurringSeries,
  diffDays,
} from "@shepherdjerred/finance/engine/recurring.ts";
import { type LedgerFlow, loadLedgerFlows } from "./flows.ts";
import {
  centsToDollars,
  formatFullDate,
  formatMonthKey,
  formatShortDate,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type {
  FinancePrismaClient,
  PrismaRecurringWithRelations,
} from "@shepherdjerred/finance/server/prisma-store-types.ts";
import type {
  RecurringSubscription,
  RecurringUpcoming,
} from "@shepherdjerred/finance/server/types.ts";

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

type RecurringRow = {
  readonly id: string;
  readonly name: string;
  readonly merchantName: string;
  readonly accountName: string;
  readonly categoryName: string | null;
  readonly cadence: PrismaRecurringCadence;
  readonly expectedAmountCents: Cents;
  readonly lastAmountCents: Cents | null;
  readonly nextDueDate: Date | null;
  readonly isAutoDetected: boolean;
};

function toRecurringRow(row: PrismaRecurringWithRelations): RecurringRow {
  return {
    id: row.id,
    name: row.name,
    merchantName: row.merchant?.name ?? row.name,
    accountName: row.account?.name ?? "Unlinked",
    categoryName: row.category?.name ?? null,
    cadence: row.cadence,
    expectedAmountCents: row.expectedAmountCents,
    lastAmountCents: row.lastAmountCents,
    nextDueDate: row.nextDueDate,
    isAutoDetected: row.isAutoDetected,
  };
}

function buildUpcomingItem(
  row: RecurringRow,
  next14: boolean,
  hikeLabel: string | null,
): RecurringUpcoming {
  return {
    id: row.id,
    due: row.nextDueDate === null ? "TBD" : formatShortDate(row.nextDueDate),
    merchant: row.merchantName,
    account: row.accountName,
    cadence: row.cadence,
    amount: centsToDollars(row.expectedAmountCents),
    kind: row.categoryName ?? "Recurring",
    next14,
    ...(hikeLabel === null ? {} : { hike: hikeLabel }),
    note: row.isAutoDetected ? "Auto-detected series" : "User-defined series",
  };
}

function mapRecurringRow(row: RecurringRow, now: Date) {
  const monthlyCents = cadenceToMonthlyCents(
    row.expectedAmountCents,
    row.cadence,
  );
  const next14 = isDueWithin14Days(row.nextDueDate, now);
  const hikeLabel = computeHikeLabel(
    row.expectedAmountCents,
    row.lastAmountCents,
  );
  const upcoming = buildUpcomingItem(row, next14, hikeLabel);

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
    account: row.accountName,
    monthly: centsToDollars(monthlyCents),
    prev: centsToDollars(prevCents),
    hike: hikeLabel,
    cadence: row.cadence,
    note: row.categoryName ?? "Subscription",
  };
  return {
    upcoming,
    subscription,
    monthlyCents,
    upcoming14dCents: next14 ? absCents(row.expectedAmountCents) : 0n,
  };
}

/** Days a charge may run late before its series counts as ended. */
const LATE_DAYS = 10;

/** Series found in the last thirteen months of the ledger. */
async function detectRecurring(
  prisma: FinancePrismaClient,
  now: Date,
  knownNames: ReadonlySet<string>,
): Promise<readonly RecurringRow[]> {
  const today = formatFullDate(now);
  const flows = await loadLedgerFlows(prisma, {
    start: new Date(
      `${shiftYearMonth(formatMonthKey(now), -13)}-01T00:00:00.000Z`,
    ),
    end: now,
  });
  const counted = flows.filter(
    (flow) =>
      flow.flow === "spending" ||
      flow.flow === "debt_payment" ||
      flow.flow === "income",
  );
  const latest = new Map<string, LedgerFlow>();
  for (const flow of counted) {
    const key = `${flow.merchantName}:${flow.date}`;
    latest.set(key, flow);
  }
  // Ignores the few cents a metered bill moves each month.
  const priceChanges = new Map(
    detectPriceChanges(counted.filter((flow) => flow.amountCents < 0n)).map(
      (change) => [change.merchantName, -change.previousCents],
    ),
  );
  return detectRecurringSeries(counted)
    .filter(
      (series) =>
        !knownNames.has(series.normalizedMerchant) &&
        diffDays(series.nextDueDate, today) <= LATE_DAYS,
    )
    .map((series): RecurringRow => {
      const last = latest.get(`${series.merchantName}:${series.lastSeenDate}`);
      return {
        id: `${series.normalizedMerchant}:${series.expectedAmountCents < 0n ? "out" : "in"}`,
        name: series.merchantName,
        merchantName: series.merchantName,
        accountName: last?.accountName ?? "Unlinked",
        categoryName: last?.categoryName ?? null,
        cadence: series.cadence,
        // The newest charge is the best guess for the next one.
        expectedAmountCents: series.lastAmountCents,
        lastAmountCents:
          priceChanges.get(series.merchantName) ?? series.lastAmountCents,
        nextDueDate: new Date(`${series.nextDueDate}T00:00:00.000Z`),
        isAutoDetected: true,
      };
    });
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
  const saved = await prisma.recurringSeries.findMany({
    where: { isActive: true },
    include: { account: true, category: true, merchant: true },
    orderBy: { nextDueDate: "asc" },
  });
  const savedRows = saved.map((row) => toRecurringRow(row));
  const detected = await detectRecurring(
    prisma,
    now,
    new Set(savedRows.map((row) => row.merchantName.trim().toLowerCase())),
  );
  const rows = [...savedRows, ...detected].toSorted(
    (a, b) =>
      (a.nextDueDate?.getTime() ?? Number.POSITIVE_INFINITY) -
      (b.nextDueDate?.getTime() ?? Number.POSITIVE_INFINITY),
  );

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
