/** USAA auto and property insurance bills. */

import type { Cents } from "@shepherdjerred/finance/engine/money.ts";
import { parseUsaaStatementText } from "@shepherdjerred/finance/enrichment/vendors/usaa.ts";
import type { DocumentRecords } from "./records.ts";
import { moneyOnLine, pdfLines } from "./text.ts";
import { type DocumentContent, DocumentParseError } from "./types.ts";

const AUTO_POLICY = /^WA Auto \d/;
const RENTERS_POLICY = /^WA Renters Insurance \d/;

/**
 * The amount due now. Each policy prints its remaining balance and then the
 * amount due, on its own line or the next one.
 */
function amountDue(lines: readonly string[], policy: RegExp): Cents {
  const at = lines.findIndex((line) => policy.test(line));
  const amounts =
    at === -1 ? [] : lines.slice(at, at + 2).map((line) => moneyOnLine(line));
  const [, due] = amounts.find((row) => row.length === 2) ?? [];
  if (due === undefined) {
    throw new DocumentParseError(
      "unrecognized_layout",
      "No amount due for an auto or renters policy",
    );
  }
  return due;
}

export function parseUsaaBill(content: DocumentContent): DocumentRecords {
  const lines = pdfLines(content);
  // The shared parser reads the dates and the amount drafted.
  const bill = parseUsaaStatementText(lines.join("\n"));
  if (
    bill === null ||
    !lines.some((line) => line.startsWith("Draft Amount on"))
  ) {
    throw new DocumentParseError("unrecognized_layout", "Not a USAA bill");
  }
  const autoAmountCents = amountDue(lines, AUTO_POLICY);
  const rentersAmountCents = amountDue(lines, RENTERS_POLICY);
  // Late fees and past-due amounts can only add to what the policies are due.
  if (autoAmountCents + rentersAmountCents > bill.totalAmountCents) {
    throw new DocumentParseError(
      "inconsistent_figures",
      "The policies are due more than the amount drafted",
    );
  }
  return {
    type: "insurance-bills",
    items: [
      {
        statementDate: bill.statementDate,
        draftDate: bill.draftDate,
        totalAmountCents: bill.totalAmountCents,
        autoAmountCents,
        rentersAmountCents,
      },
    ],
  };
}
