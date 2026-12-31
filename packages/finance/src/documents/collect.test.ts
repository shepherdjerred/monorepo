import { expect, test } from "vitest";
import type { EnrichmentTransactionInput } from "@shepherdjerred/finance/enrichment/types.ts";
import { collectDocumentEvidence } from "./collect.ts";
import { parseDocument } from "./parse.ts";
import type { StoredDocument } from "./records.ts";
import { payslipPage, pdf, textFile } from "./testing/pages.ts";
import type { DocumentContent, DocumentKind } from "./types.ts";

function stored(kind: DocumentKind, content: DocumentContent): StoredDocument {
  const result = parseDocument(kind, content);
  if (!result.ok) throw new Error(result.error.message);
  return { id: kind, kind, title: `${kind} file`, records: result.records };
}

function tx(
  merchant: string,
  date: string,
  amountCents: bigint,
): EnrichmentTransactionInput {
  return {
    id: `${merchant} ${date}`,
    merchant,
    date,
    amountCents,
    accountName: "Example Checking",
    status: "review",
  };
}

const EQUITY = textFile(
  '"Date","Action","Symbol","Description","Quantity"',
  '"03/01/2030","Lapse","EXMP","Restricted Stock Lapse","10"',
  '"","","","","","","","","01/01/2029","100001","$100.00","","4","6","$400.00"',
);
const HISTORY = textFile(
  '"Date","Action","Fees & Comm","Amount"',
  '"03/04/2030","MoneyLink Transfer","","-$1000.10"',
);
const SALES = textFile(
  '"Symbol","Closed Date","Quantity","Closing Price","Proceeds","Cost Basis (CB)","Total Gain/Loss ($)"',
  '"EXMP","03/01/2030","10","$100.00","$1,000.00","$1,070.00","-$70.00"',
);

test("a paycheck named only after the employer matches its payslip", () => {
  const evidence = collectDocumentEvidence(
    [
      tx("Example Works", "2030-01-18", 290_000n),
      tx("Unrelated", "2030-01-18", 290_000n),
    ],
    [stored("payslip", pdf(payslipPage()))],
  );
  expect(evidence).toMatchObject([
    { transactionId: "Example Works 2030-01-18", emailRefIds: [] },
  ]);
});

test("cash from selling shares is not mistaken for their release", () => {
  const evidence = collectDocumentEvidence(
    [
      tx("Schwab Restricted Stock", "2030-03-02", 0n),
      tx("Schwab", "2030-03-05", 100_010n),
    ],
    // Overlapping exports repeat the same release and sale.
    [
      stored("schwab-equity", EQUITY),
      stored("schwab-equity", EQUITY),
      stored("schwab-brokerage", HISTORY),
      stored("schwab-brokerage", HISTORY),
      stored("schwab-brokerage", SALES),
    ],
  );
  expect(evidence).toHaveLength(2);
  expect(evidence[0]?.note).toContain("10 vested @ $100.00 = $1,000.00");
  expect(evidence[1]?.note).toContain("cost basis $1,070.00 | loss $70.00");
  expect(evidence[1]).not.toHaveProperty("proposedCategory");
});

test("equal transfers in one window are left alone", () => {
  const twice = textFile(
    '"Date","Action","Fees & Comm","Amount"',
    '"03/04/2030","MoneyLink Transfer","","-$1000.10"',
    '"03/05/2030","MoneyLink Transfer","","-$1000.10"',
  );
  expect(
    collectDocumentEvidence(
      [tx("Schwab", "2030-03-05", 100_010n)],
      [stored("schwab-brokerage", twice)],
    ),
  ).toEqual([]);
});

test("a loan payment splits into categories the ledger uses", () => {
  const edfinancial = stored(
    "edfinancial",
    textFile(
      "Date,Description,Principal,Interest,Fees,Total,",
      "01/01/2029,DISBURSEMENT,$1000.00,$0.00,$0.00,$1000.00,",
      "05/01/2030,PAYMENT,-$80.00,-$20.00,$0.00,-$100.00,",
    ),
  );
  const [evidence] = collectDocumentEvidence(
    [tx("US Department of Education", "2030-05-02", -10_000n)],
    [edfinancial],
  );
  expect(evidence?.splits).toMatchObject([
    { amountCents: -8000n, category: "Loan Repayment" },
    { amountCents: -2000n, category: "Loan Interest" },
  ]);
});

test("a Venmo payment names who was paid", () => {
  const venmo = stored(
    "venmo",
    textFile(
      "ID,Datetime,Type,Status,Note,From,To,Amount (total)",
      "1,2030-02-01T10:00:00,Payment,Complete,Dinner,Alex Example,Sam Sample,- $20.00",
    ),
  );
  expect(
    collectDocumentEvidence([tx("Venmo", "2030-02-02", -2000n)], [venmo]),
  ).toMatchObject([
    { proposedMerchant: "Venmo — Sam Sample", emailRefIds: [] },
  ]);
});

test("two equal fill-ups on one day are two receipts, copies are not", () => {
  const fuel = (transaction: string) =>
    stored(
      "costco",
      pdf([
        "Date: 04/03/30",
        "Pump Gallons Price",
        "Total Sale $40.00",
        `TranID# ${transaction}`,
      ]),
    );
  const orderFile = stored(
    "costco",
    textFile(
      JSON.stringify({
        orders: [
          {
            orderId: "2030-04-03_Example_Fuel_40.00",
            date: "2030-04-03",
            total: 40,
            items: [{ title: "Fuel", price: 40 }],
            source: "warehouse",
          },
        ],
      }),
    ),
  );
  const fillUps = [
    tx("Costco Gas", "2030-04-03", -4000n),
    tx("Costco Gas", "2030-04-04", -4000n),
    tx("Costco Gas", "2030-04-05", -4000n),
  ];
  const evidence = collectDocumentEvidence(fillUps, [
    orderFile,
    fuel("100000000001"),
    fuel("100000000001"),
    fuel("100000000002"),
  ]);
  expect(evidence).toHaveLength(2);
  expect(new Set(evidence.map((found) => found.documentTitle))).toEqual(
    new Set(["Costco Receipt #100000000001", "Costco Receipt #100000000002"]),
  );
  expect(collectDocumentEvidence(fillUps, [orderFile])).toHaveLength(1);
});
