/** Matches imported documents to transactions, for the grooming run. */

import type {
  EnrichmentTransactionInput,
  VendorMatchEvidence,
} from "@shepherdjerred/finance/enrichment/types.ts";
import { matchCostcoTransactions } from "@shepherdjerred/finance/enrichment/vendors/costco.ts";
import { matchLoanTransactions } from "@shepherdjerred/finance/enrichment/vendors/loan-statement.ts";
import { matchSchwabVestTransactions } from "@shepherdjerred/finance/enrichment/vendors/schwab-equity.ts";
import { matchUsaaTransactions } from "@shepherdjerred/finance/enrichment/vendors/usaa.ts";
import { matchVenmoTransactions } from "@shepherdjerred/finance/enrichment/vendors/venmo.ts";
import { matchWorkdayPayslips } from "@shepherdjerred/finance/enrichment/vendors/workday-payslip.ts";
import { matchBrokerageCash } from "./brokerage-match.ts";
import type { DocumentRecords, StoredDocument } from "./records.ts";

type RecordsOf<T extends DocumentRecords["type"]> = Extract<
  DocumentRecords,
  { type: T }
>["items"][number];

/** Exports overlap, so the same record can come from several files. */
function unique<T>(records: readonly T[], key: (record: T) => unknown[]): T[] {
  const byKey = new Map<string, T>();
  for (const record of records) {
    const id = key(record).map(String).join("|");
    if (!byKey.has(id)) byKey.set(id, record);
  }
  return [...byKey.values()];
}

/**
 * One of each receipt. A printed receipt has its own number. The order
 * file an older importer kept names the same receipts after their files, so its
 * entries count only beyond the printed receipts that look alike.
 */
function uniqueReceipts(
  receipts: readonly RecordsOf<"receipts">[],
): RecordsOf<"receipts">[] {
  const alike = Map.groupBy(
    unique(receipts, (r) => [r.orderId]),
    (r) => [r.date, r.totalCents, r.items.length].map(String).join("|"),
  );
  return [...alike.values()].flatMap((group) => {
    const printed = group.filter((r) => /^\d+$/.test(r.orderId));
    const named = group.filter((r) => !/^\d+$/.test(r.orderId));
    return [...printed, ...named.slice(printed.length)];
  });
}

function groupRecords(documents: readonly StoredDocument[]) {
  const payslips: RecordsOf<"payslips">[] = [];
  const vests: RecordsOf<"vests">[] = [];
  const movements: RecordsOf<"cash-movements">[] = [];
  const sales: RecordsOf<"share-sales">[] = [];
  const venmo: RecordsOf<"venmo-payments">[] = [];
  const bills: RecordsOf<"insurance-bills">[] = [];
  const receipts: RecordsOf<"receipts">[] = [];
  const loanPayments: RecordsOf<"loan-payments">[] = [];
  for (const { records } of documents) {
    switch (records.type) {
      case "grants":
        // Scheduled awards aren't transactions.
        break;
      case "payslips":
        payslips.push(...records.items);
        break;
      case "vests":
        vests.push(...records.items);
        break;
      case "cash-movements":
        movements.push(...records.items);
        break;
      case "share-sales":
        sales.push(...records.items);
        break;
      case "venmo-payments":
        venmo.push(...records.items);
        break;
      case "insurance-bills":
        bills.push(...records.items);
        break;
      case "receipts":
        receipts.push(...records.items);
        break;
      case "loan-payments":
        loanPayments.push(...records.items);
        break;
    }
  }
  return {
    payslips: unique(payslips, (p) => [p.payDate, p.periodEnd, p.netPayCents]),
    vests: unique(vests, (v) => [
      v.vestDate,
      v.grantId,
      v.sharesVested,
      v.fmvCents,
    ]),
    movements: unique(movements, (m) => [m.type, m.date, m.amountCents]),
    sales: unique(sales, (s) => [s.symbol, s.soldDate, s.proceedsCents]),
    venmo: unique(venmo, (v) => [v.transactionId]),
    bills: unique(bills, (b) => [b.draftDate, b.totalAmountCents]),
    receipts: uniqueReceipts(receipts),
    loanPayments: unique(loanPayments, (l) => [
      l.servicer,
      l.loanId,
      l.date,
      l.paymentAmountCents,
    ]),
  };
}

/**
 * At most one piece of evidence per transaction. `emailRefIds` is always
 * empty; `documentTitle` names the document.
 */
export function collectDocumentEvidence(
  transactions: readonly EnrichmentTransactionInput[],
  documents: readonly StoredDocument[],
): VendorMatchEvidence[] {
  const records = groupRecords(documents);
  return unique(
    [
      ...matchWorkdayPayslips(transactions, records.payslips),
      ...matchSchwabVestTransactions(transactions, records.vests),
      ...matchBrokerageCash(transactions, records.movements, records.sales),
      ...matchVenmoTransactions(transactions, records.venmo),
      ...matchUsaaTransactions(transactions, records.bills),
      ...matchCostcoTransactions(transactions, records.receipts),
      ...matchLoanTransactions(transactions, records.loanPayments),
    ],
    (evidence) => [evidence.transactionId],
  );
}
