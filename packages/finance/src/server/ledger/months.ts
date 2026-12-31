/** One month of money: what changed net worth, and where it went. */

import type { AccountType as PrismaAccountType } from "#generated/prisma/client.ts";
import type { BridgeGroup } from "@shepherdjerred/finance/engine/bridge-input.ts";
import {
  buildBridge,
  type BridgePartKind,
  type BridgeStepId,
} from "@shepherdjerred/finance/engine/bridge.ts";
import {
  type FlowType,
  totalFlows,
} from "@shepherdjerred/finance/engine/flows.ts";
import {
  divideRoundHalfUp,
  sumCents,
} from "@shepherdjerred/finance/engine/money.ts";
import type { BalanceReading } from "@shepherdjerred/finance/engine/share-sales.ts";
import {
  lastDayOfMonth,
  monthsBetween,
  shiftYearMonth,
} from "@shepherdjerred/finance/engine/months.ts";
import { netWorthPoint } from "@shepherdjerred/finance/engine/net-worth.ts";
import {
  centsToDollars,
  formatFullDate,
  formatMonthKey,
} from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { FinancePrismaClient } from "@shepherdjerred/finance/server/prisma-store-types.ts";
import { loadBalanceHistory, type BalanceHistory } from "./balances.ts";
import { type LedgerFlow, loadLedgerFlows } from "./flows.ts";

const BRIDGE_GROUPS: Readonly<Record<PrismaAccountType, BridgeGroup>> = {
  checking: "cash",
  savings: "cash",
  cash: "cash",
  credit_card: "card",
  loan: "loan",
  investment: "investment",
  retirement: "investment",
  real_estate: "property",
  vehicle: "property",
  other: "other",
};

/** Money kept, spent or earned; a transfer is none of these. */
export type CountedFlow = Exclude<FlowType, "transfer">;

export type MonthSummary = {
  readonly month: string; // YYYY-MM
  /** Null when no balance was recorded that month or before it. */
  readonly netWorth: number | null;
  readonly owned: number | null;
  readonly owed: number | null;
  /** Null for the first month, which has nothing to compare with. */
  readonly change: number | null;
};

export type MonthBridge = {
  readonly start: number;
  readonly end: number;
  readonly change: number;
  /** Sales of shares that already counted. They change no total. */
  readonly countedSale: number;
  /** The `rows` behind the `uncounted_sale` step, by id. */
  readonly uncountedSaleIds: readonly string[];
  readonly steps: readonly {
    readonly id: BridgeStepId;
    readonly amount: number;
    readonly parts: readonly {
      readonly kind: BridgePartKind;
      readonly accountId: string | null;
      readonly name: string | null;
      readonly amount: number;
    }[];
  }[];
};

export type MonthDetail = MonthSummary & {
  readonly bridge: MonthBridge | null;
  readonly income: number;
  readonly equitySale: number;
  readonly spending: number;
  /** Income minus spending, with share sales counted. */
  readonly kept: number;
  readonly keptRateBps: number | null;
  readonly keptRateWithEquityBps: number | null;
  readonly debtPaid: number;
  readonly invested: number;
  /** What is left of the money kept. Negative when cash paid for the rest. */
  readonly addedToCash: number;
  /** Largest first. More money back than spent makes one negative. */
  readonly categories: readonly {
    readonly name: string;
    readonly amount: number;
    readonly count: number;
  }[];
};

export type MonthRow = {
  readonly id: string;
  readonly transactionId: string;
  readonly date: string;
  readonly merchant: string;
  readonly account: string;
  readonly category: string;
  readonly amount: number;
};

export type MonthRows = {
  readonly total: number;
  readonly rows: readonly MonthRow[];
  /** Average of the six months before, once there are six. */
  readonly usual: number | null;
};

export type MonthReports = {
  readonly list: () => Promise<{
    readonly today: string;
    readonly currentMonth: string;
    /** Every month with a balance or a transaction, oldest first. */
    readonly months: readonly MonthSummary[];
  }>;
  /** Null when the month is outside the ledger's history. */
  readonly get: (month: string) => Promise<MonthDetail | null>;
  /** The transactions behind one figure of `get`; they add up to it. */
  readonly rows: (input: {
    readonly month: string;
    readonly flow: CountedFlow;
    readonly category?: string | undefined;
  }) => Promise<MonthRows>;
};

function monthRange(first: string, last: string) {
  return {
    start: new Date(`${first}-01T00:00:00.000Z`),
    end: new Date(`${lastDayOfMonth(last)}T00:00:00.000Z`),
  };
}

function summarize(
  history: BalanceHistory,
  firstMonth: string,
  currentMonth: string,
): readonly MonthSummary[] {
  const points = new Map(
    history.months.map((row) => [row.month, netWorthPoint(row)]),
  );
  return monthsBetween(firstMonth, currentMonth).map((month) => {
    const point = points.get(month);
    const before = points.get(shiftYearMonth(month, -1));
    return {
      month,
      netWorth:
        point === undefined ? null : centsToDollars(point.netWorthCents),
      owned: point === undefined ? null : centsToDollars(point.assetsCents),
      owed: point === undefined ? null : centsToDollars(point.debtCents),
      change:
        point === undefined || before === undefined
          ? null
          : centsToDollars(point.netWorthCents - before.netWorthCents),
    };
  });
}

function toBridge(
  history: BalanceHistory,
  month: string,
  flows: readonly LedgerFlow[],
  readings: readonly BalanceReading[],
): MonthBridge | null {
  const end = history.months.find((row) => row.month === month);
  const previous = shiftYearMonth(month, -1);
  const start = history.months.find((row) => row.month === previous);
  if (start === undefined || end === undefined) return null;
  const bridge = buildBridge({
    accounts: history.accounts
      .filter((row) => row.status !== "excluded")
      .map((row) => ({
        id: row.id,
        name: row.name,
        group: BRIDGE_GROUPS[row.type],
        startCents: start.balances.get(row.id) ?? null,
        endCents: end.balances.get(row.id) ?? null,
      })),
    rows: flows,
    readings,
  });
  return {
    start: centsToDollars(bridge.startCents),
    end: centsToDollars(bridge.endCents),
    change: centsToDollars(bridge.changeCents),
    countedSale: centsToDollars(bridge.countedSaleCents),
    uncountedSaleIds: bridge.uncountedSaleIds,
    steps: bridge.steps.map((step) => ({
      id: step.id,
      amount: centsToDollars(step.amountCents),
      parts: step.parts.map(({ amountCents, ...part }) => ({
        ...part,
        amount: centsToDollars(amountCents),
      })),
    })),
  };
}

/** Every balance read in the month, not only the closing ones. */
async function loadReadings(
  prisma: FinancePrismaClient,
  { start, end }: ReturnType<typeof monthRange>,
): Promise<readonly BalanceReading[]> {
  const rows = await prisma.balanceSnapshot.findMany({
    where: { asOfDate: { gte: start, lte: end } },
    orderBy: { asOfDate: "asc" },
  });
  return rows.map((row) => ({
    accountId: row.accountId,
    date: formatFullDate(row.asOfDate),
    balanceCents: row.balanceCents,
  }));
}

function spendingByCategory(flows: readonly LedgerFlow[]) {
  const groups = Map.groupBy(
    flows.filter((flow) => flow.flow === "spending"),
    (flow) => flow.categoryName,
  );
  return [...groups]
    .map(([name, rows]) => ({
      name,
      amount: centsToDollars(-sumCents(rows.map((row) => row.amountCents))),
      count: rows.length,
    }))
    .filter((category) => category.amount !== 0)
    .toSorted((a, b) => b.amount - a.amount);
}

function toDetail(
  summary: MonthSummary,
  history: BalanceHistory,
  flows: readonly LedgerFlow[],
  readings: readonly BalanceReading[],
): MonthDetail {
  const totals = totalFlows(flows);
  return {
    ...summary,
    bridge: toBridge(history, summary.month, flows, readings),
    income: centsToDollars(totals.incomeCents),
    equitySale: centsToDollars(totals.equitySaleCents),
    spending: centsToDollars(totals.spendingCents),
    kept: centsToDollars(totals.savedWithEquityCents),
    keptRateBps: totals.savingsRateBps,
    keptRateWithEquityBps: totals.savingsRateWithEquityBps,
    debtPaid: centsToDollars(totals.debtPaymentCents),
    invested: centsToDollars(totals.investmentCents),
    addedToCash: centsToDollars(
      totals.savedWithEquityCents -
        totals.debtPaymentCents -
        totals.investmentCents,
    ),
    categories: spendingByCategory(flows),
  };
}

const USUAL_MONTHS = 6;

function total(rows: readonly LedgerFlow[]): bigint {
  return sumCents(rows.map((row) => row.amountCents));
}

export function createMonthReports(
  prisma: FinancePrismaClient,
  today: () => Date,
): MonthReports {
  /** Transactions can go back further than the first recorded balance. */
  async function firstMonth(history: BalanceHistory): Promise<string> {
    const oldest = await prisma.transaction.findFirst({
      where: { isHidden: false, account: { status: { not: "excluded" } } },
      orderBy: { date: "asc" },
    });
    const months = [history.months[0]?.month ?? formatMonthKey(today())];
    if (oldest !== null) months.push(formatMonthKey(oldest.date));
    return months.toSorted((a, b) => a.localeCompare(b))[0] ?? "";
  }

  async function summaries() {
    const history = await loadBalanceHistory(prisma, today());
    const months = summarize(
      history,
      await firstMonth(history),
      formatMonthKey(today()),
    );
    return { history, months };
  }

  return {
    async list() {
      const { months } = await summaries();
      return {
        today: formatFullDate(today()),
        currentMonth: formatMonthKey(today()),
        months,
      };
    },

    async get(month) {
      const range = monthRange(month, month);
      const [{ history, months }, flows, readings] = await Promise.all([
        summaries(),
        loadLedgerFlows(prisma, range),
        loadReadings(prisma, range),
      ]);
      const summary = months.find((row) => row.month === month);
      return summary === undefined
        ? null
        : toDetail(summary, history, flows, readings);
    },

    async rows({ month, flow, category }) {
      const first = shiftYearMonth(month, -USUAL_MONTHS);
      const all = await loadLedgerFlows(prisma, monthRange(first, month));
      const oldest = all.reduce(
        (min, row) => (row.date < min ? row.date : min),
        `${month}-01`,
      );
      const matching = all.filter(
        (row) =>
          row.flow === flow &&
          (category === undefined || row.categoryName === category),
      );
      const rows = matching.filter((row) => row.date.startsWith(month));
      return {
        total: centsToDollars(total(rows)),
        usual: oldest.startsWith(first)
          ? centsToDollars(
              divideRoundHalfUp(
                total(matching) - total(rows),
                BigInt(USUAL_MONTHS),
              ),
            )
          : null,
        rows: rows
          .toSorted((a, b) => b.date.localeCompare(a.date))
          .map((row) => ({
            id: row.id,
            transactionId: row.transactionId,
            date: row.date,
            merchant: row.merchantName,
            account: row.accountName,
            category: row.categoryName,
            amount: centsToDollars(row.amountCents),
          })),
      };
    },
  };
}
