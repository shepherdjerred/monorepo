import { YahooEodPriceAdapter } from "@shepherdjerred/finance/connectors/adapters/yahoo-eod.ts";
import { DocumentRecordsSchema } from "@shepherdjerred/finance/documents/records.ts";
import { schedule } from "@shepherdjerred/finance/engine/equity/schedule.ts";
import { flowOf } from "@shepherdjerred/finance/server/ledger/flows.ts";
import { formatFullDate } from "@shepherdjerred/finance/server/prisma-store-mappers.ts";
import type { FinancePrismaClient } from "@shepherdjerred/finance/server/prisma-store-types.ts";

import { createLogger } from "@shepherdjerred/otel-ts/logger";

const logger = createLogger({ service: "finance" });

type Quote = { price: number; date: string; fromWorkbook?: boolean };
async function quote(): Promise<Quote | null> {
  const prices = new YahooEodPriceAdapter({
    fetch: (url, options) =>
      fetch(url, { ...options, signal: AbortSignal.timeout(3500) }),
  });
  try {
    const [value] = await prices.fetchQuotes(["PINS"]);
    if (value?.symbol === "PINS" && value.currency === "USD") {
      return { price: value.priceCents / 100, date: value.asOf.slice(0, 10) };
    }
  } catch {
    logger.warn(
      "PINS quote unavailable. Using the dated workbook valuation when present.",
    );
  }
  return null;
}

async function settlements(db: FinancePrismaClient, start: Date, end: Date) {
  const trades = await db.transaction.findMany({
    where: {
      isHidden: false,
      isSplitParent: false,
      account: { status: { not: "excluded" } },
      date: { gte: start, lte: end },
      OR: ["PINS", "Pinterest"].map((contains) => ({
        merchantName: { contains, mode: "insensitive" as const },
      })),
    },
    include: { account: true, category: true },
  });
  return trades
    .filter(
      (row) =>
        !row.pending &&
        row.amountCents > 0n &&
        row.account?.type === "investment" &&
        /\b(?:pins|pinterest)\b/iu.test(row.merchantName) &&
        flowOf(row) === "equity_sale",
    )
    .map((row) => ({
      date: formatFullDate(row.date),
      amount: Number(row.amountCents) / 100,
    }));
}

export function createEquity(db: FinancePrismaClient, today: () => Date) {
  return {
    async get() {
      const day = formatFullDate(today());
      const docs = await db.archivedDocument.findMany({
        where: { kind: { in: ["schwab-equity", "schwab-brokerage"] } },
        orderBy: { createdAt: "asc" },
      });
      const records = docs.map((d) => DocumentRecordsSchema.parse(d.metadata));
      const first = records
        .flatMap((d) =>
          d.type === "vests" ? d.items.map((r) => r.vestDate) : [],
        )
        .toSorted()[0];
      const transactions =
        first === undefined
          ? []
          : await settlements(db, new Date(first), today());
      const { reportedShares, ...report } = schedule(
        records,
        transactions,
        day,
      );
      const dated =
        report.asOf !== null &&
        report.reportedValue !== null &&
        report.reportedValue > 0 &&
        reportedShares > 0
          ? {
              price: report.reportedValue / reportedShares,
              date: report.asOf,
              fromWorkbook: true,
            }
          : null;
      const market = report.upcoming.length === 0 ? null : await quote();
      return {
        ...report,
        quote: market ?? dated,
      };
    },
  };
}

export type EquityReport = Awaited<
  ReturnType<ReturnType<typeof createEquity>["get"]>
>;
