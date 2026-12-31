/**
 * Schwab brokerage exports. The transaction history says when cash left; the
 * realized gain/loss export says what the shares cost. Which file is which is
 * read from its columns, not its name.
 */

import type { Cents } from "@shepherdjerred/finance/engine/money.ts";
import { tryParseDollarsToCents } from "@shepherdjerred/finance/enrichment/vendors/utils.ts";
import type { CashMovement, DocumentRecords, ShareSale } from "./records.ts";
import { type CsvRow, csvTable, parseQuantity, statementDate } from "./text.ts";
import { type DocumentContent, DocumentParseError } from "./types.ts";

const MOVEMENT_TYPES: Readonly<Record<string, CashMovement["type"]>> = {
  "MoneyLink Transfer": "transfer",
  "Credit Interest": "interest",
};

function unreadable(what: string): DocumentParseError {
  return new DocumentParseError("unrecognized_layout", what);
}

function amount(row: CsvRow, column: string): Cents {
  const cents = tryParseDollarsToCents(row(column));
  if (cents === undefined) throw unreadable(`No amount under "${column}"`);
  return cents;
}

function toMovements(rows: readonly CsvRow[]): CashMovement[] {
  const movements: CashMovement[] = [];
  for (const row of rows) {
    const type = MOVEMENT_TYPES[row("Action")];
    if (type === undefined) continue;
    // A late posting reads "03/02/2030 as of 03/01/2030".
    const date = statementDate(row("Date").slice(0, 10));
    if (date === undefined) throw unreadable("A row has no date");
    movements.push({ type, date, amountCents: amount(row, "Amount") });
  }
  return movements;
}

/** One sale is one row, or one row per lot in the lot-level export. */
function toSales(
  rows: readonly CsvRow[],
  gainColumn: string,
  priceColumn: string,
): ShareSale[] {
  const sales = new Map<string, ShareSale>();
  for (const row of rows) {
    const symbol = row("Symbol");
    const soldDate = statementDate(row("Closed Date"));
    // The closing total repeats the columns without a date.
    if (soldDate === undefined) continue;
    const quantity = parseQuantity(row("Quantity"));
    if (quantity === undefined) throw unreadable("A sale has no quantity");
    const key = `${symbol}|${soldDate}|${row(priceColumn)}`;
    const lots = sales.get(key);
    sales.set(key, {
      symbol,
      soldDate,
      quantity: (lots?.quantity ?? 0) + quantity,
      proceedsCents: (lots?.proceedsCents ?? 0n) + amount(row, "Proceeds"),
      costBasisCents:
        (lots?.costBasisCents ?? 0n) + amount(row, "Cost Basis (CB)"),
      gainLossCents: (lots?.gainLossCents ?? 0n) + amount(row, gainColumn),
    });
  }
  return [...sales.values()];
}

export function parseBrokerageExport(
  content: DocumentContent,
): DocumentRecords {
  const history = csvTable(content, [
    "Date",
    "Action",
    "Fees & Comm",
    "Amount",
  ]);
  if (history !== undefined) {
    return { type: "cash-movements", items: toMovements(history) };
  }
  for (const [gainColumn, priceColumn] of [
    ["Total Gain/Loss ($)", "Closing Price"],
    ["Gain/Loss ($)", "Proceeds Per Share"],
  ] as const) {
    const sales = csvTable(content, ["Closed Date", gainColumn, priceColumn]);
    if (sales !== undefined) {
      return {
        type: "share-sales",
        items: toSales(sales, gainColumn, priceColumn),
      };
    }
  }
  throw unreadable("Neither a transaction history nor a realized gain/loss");
}
