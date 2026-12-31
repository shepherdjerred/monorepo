/** Venmo account statements exported as CSV. */

import { parseDollarsToCents } from "@shepherdjerred/finance/engine/money.ts";
import type { DocumentRecords, VenmoRecord } from "./records.ts";
import { type CsvRow, csvTable } from "./text.ts";
import { type DocumentContent, DocumentParseError } from "./types.ts";

const AMOUNT = "Amount (total)";
/** The rest are transfers to a bank, card payments and rewards. */
const PAYMENT_TYPES = new Set(["Payment", "Charge", "Merchant Transaction"]);

function toPayment(row: CsvRow): VenmoRecord {
  const amountCents = parseDollarsToCents(row(AMOUNT));
  const direction = amountCents < 0n ? "sent" : "received";
  // "From" starts the request, so a charge names its payer in "To".
  const payerColumn = row("Type") === "Charge" ? "To" : "From";
  const payeeColumn = row("Type") === "Charge" ? "From" : "To";
  return {
    transactionId: row("ID"),
    date: row("Datetime").slice(0, 10),
    direction,
    counterparty: row(direction === "sent" ? payeeColumn : payerColumn),
    amountCents,
    memo: row("Note").replaceAll(/\s+/g, " "),
  };
}

export function parseVenmoStatement(content: DocumentContent): DocumentRecords {
  const rows = csvTable(content, ["ID", "Datetime", "Type", "Status", AMOUNT]);
  if (rows === undefined) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "Not a Venmo statement",
    );
  }
  return {
    type: "venmo-payments",
    items: rows
      .filter(
        (row) => PAYMENT_TYPES.has(row("Type")) && row("Status") === "Complete",
      )
      .map((row) => toPayment(row)),
  };
}
