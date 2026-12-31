import { describe, expect, test } from "vitest";
import { parseDocument } from "./parse.ts";
import { DocumentRecordsSchema, recordsToJson } from "./records.ts";
import { payslipPage, pdf, textFile } from "./testing/pages.ts";
import type { DocumentContent, DocumentKind } from "./types.ts";

function records(kind: DocumentKind, content: DocumentContent) {
  const result = parseDocument(kind, content);
  if (!result.ok) throw new Error(result.error.message);
  // What is stored must read back as what was parsed.
  const stored = DocumentRecordsSchema.parse(recordsToJson(result.records));
  expect(stored).toEqual(result.records);
  return stored.items;
}

function errorCode(kind: DocumentKind, content: DocumentContent) {
  const result = parseDocument(kind, content);
  return result.ok ? undefined : result.error.code;
}

const usaaBill = (draft: string) =>
  pdf([
    "Statement Date: 12/20/2030",
    "th",
    `Draft Amount on Jan. 7 ${draft}`,
    "WA Auto 0001",
    "900.00 150.00",
    "WA Renters Insurance 001",
    "120.00 20.00",
  ]);

const costcoReceipt = (subtotal: string) =>
  pdf([
    "2030-04-02, 10 : 00",
    "1234567890123456789012",
    "E 1000001 EXAMPLE BREAD 8.00 N",
    "EXAMPLE PAPER",
    "1000002 20.00 Y",
    "TOWELS",
    "900001 / 1000002 4.00-",
    `SUBTOTAL ${subtotal}`,
    "TAX 1.60",
    "**** TOTAL 25.60",
    "04/02/2030 09:30 1 2 3 4",
  ]);

const audiResult = (...lines: string[]) =>
  parseDocument("audi", pdf(["Ac c ount Num ber: 1 2 3 4 5 6 7 8", ...lines]));

const penfedStatement = (balance: string) =>
  pdf([
    "CONSOLIDATED STATEMENT",
    "Regular Share Account",
    "Summary for Account Number: 00001111-01-1",
    "05/01/30 Ach Credit By Member 5.00 5.00",
    "Used Vehicle Loan",
    "Summary for Account Number: 00002222-02-2",
    "05/01/30 Previous Balance $10,000.00",
    `05/15/30 Payment 50.00 250.00 ${balance}`,
  ]);

describe("payslips", () => {
  test("reads this period's column on both sides of the page", () => {
    const [payslip] = records("payslip", pdf(payslipPage()));
    expect(payslip).toMatchObject({
      employer: "Example Works, Inc.",
      payDate: "2030-01-18",
      netPayCents: 290_000n,
      federalTaxCents: 50_000n,
      waPfmlCents: 6000n,
      retirement401kPreTaxCents: 20_000n,
      esppCents: 9000n,
      employerLines: [{ label: "401(k) Employer Match", amountCents: 10_000n }],
      lines: expect.not.arrayContaining([
        expect.objectContaining({ label: "Sign on Bonus" }),
      ]),
    });
  });

  test("refuses rows that miss the printed total", () => {
    expect(errorCode("payslip", pdf(payslipPage("499.00")))).toBe(
      "inconsistent_figures",
    );
  });
});

describe("statements", () => {
  test("splits a USAA draft by what each policy is due, not its balance", () => {
    expect(records("usaa", usaaBill("$170.00"))).toEqual([
      {
        statementDate: "2030-12-20",
        draftDate: "2031-01-07",
        totalAmountCents: 17_000n,
        autoAmountCents: 15_000n,
        rentersAmountCents: 2000n,
      },
    ]);
    expect(errorCode("usaa", usaaBill("$160.00"))).toBe("inconsistent_figures");
  });

  test("reads Venmo payments and charges, but not bank transfers", () => {
    const items = records(
      "venmo",
      textFile(
        "Account Statement - (@example)",
        ",ID,Datetime,Type,Status,Note,From,To,Amount (total)",
        ",,,,,,,,",
        ',1,2030-02-01T10:00:00,Payment,Complete,"Dinner',
        'and drinks",Alex Example,Sam Sample,- $20.00',
        ",2,2030-02-02T10:00:00,Charge,Complete,Tickets,Alex Example,Sam Sample,+ $35.50",
        ",3,2030-02-03T10:00:00,Standard Transfer,Issued,,,,- $15.50",
      ),
    );
    expect(items).toMatchObject([
      {
        counterparty: "Sam Sample",
        amountCents: -2000n,
        memo: "Dinner and drinks",
      },
      { counterparty: "Sam Sample", amountCents: 3550n },
    ]);
  });

  test.each(["", "twenty"])("reports a Venmo amount of '%s'", (amount) => {
    const statement = textFile(
      "ID,Datetime,Type,Status,Note,From,To,Amount (total)",
      `1,2030-02-01T10:00:00,Payment,Complete,Dinner,A,B,${amount}`,
    );
    expect(errorCode("venmo", statement)).toBe("unrecognized_layout");
  });

  test("tells Schwab's three exports apart by their columns", () => {
    expect(
      records(
        "schwab-brokerage",
        textFile(
          '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
          '"03/04/2030 as of 03/03/2030","MoneyLink Transfer","","Tfr","","","","-$1000.10"',
          '"03/01/2030","Sell","EXMP","EXAMPLE INC","10","$100.00","","$1000.00"',
        ),
      ),
    ).toEqual([
      { type: "transfer", date: "2030-03-04", amountCents: -100_010n },
    ]);
    const lots = textFile(
      '"Realized Gain/Loss - Lot Details"',
      '"Symbol","Closed Date","Opened Date","Quantity","Proceeds Per Share","Proceeds","Cost Basis (CB)","Gain/Loss ($)"',
      '"EXMP","03/01/2030","01/01/2030","4","$100.00","$400.00","$500.00","-$100.00"',
      '"EXMP","03/01/2030","01/02/2030","6","$100.00","$600.00","$570.00","$30.00"',
      '"Total","","","","","$1,000.00","$1,070.00","-$70.00"',
    );
    expect(records("schwab-brokerage", lots)).toEqual([
      {
        symbol: "EXMP",
        soldDate: "2030-03-01",
        quantity: 10,
        proceedsCents: 100_000n,
        costBasisCents: 107_000n,
        gainLossCents: -7000n,
      },
    ]);
  });
});

describe("Costco receipts", () => {
  test("applies savings and joins a wrapped name", () => {
    expect(records("costco", costcoReceipt("24.00"))).toMatchObject([
      {
        orderId: "1234567890123456789012",
        date: "2030-04-02",
        totalCents: 2560n,
        items: [
          { title: "EXAMPLE BREAD", netPriceCents: 800n },
          {
            title: "EXAMPLE PAPER TOWELS",
            discountCents: -400n,
            netPriceCents: 1600n,
          },
        ],
      },
    ]);
    expect(errorCode("costco", costcoReceipt("30.00"))).toBe(
      "inconsistent_figures",
    );
  });

  test("reads fuel, online orders and Monarch's order file", () => {
    expect(
      records(
        "costco",
        pdf([
          "Date: 04/03/30",
          "Pump Gallons Price",
          "Total Sale $40.00",
          "TranID# 100000000001",
        ]),
      ),
    ).toMatchObject([{ date: "2030-04-03", totalCents: 4000n }]);
    expect(
      records(
        "costco",
        pdf([
          "Order Number Payment Method",
          "1000000001 Card ending in",
          "04/04/2030",
          "Example Mattress 1 Delivered $1,200.00",
          "Foam, Full",
          "Item #1000003",
          "Tax $120.00",
          "Order Total $1,320.00",
        ]),
      ),
    ).toMatchObject([
      {
        orderId: "1000000001",
        source: "online",
        items: [{ title: "Example Mattress Foam, Full" }],
        totalCents: 132_000n,
      },
    ]);
    const order = {
      orderId: "a",
      date: "2030-04-02",
      total: 25.6,
      items: [{ title: "EXAMPLE BREAD", price: 8 }],
      source: "warehouse",
    };
    expect(
      records("costco", textFile(JSON.stringify({ orders: [order] }))),
    ).toMatchObject([{ totalCents: 2560n }]);
  });
});

describe("loan statements", () => {
  test("keeps only the end of an Audi account number", () => {
    const result = audiResult(
      "Pa ym en t Re c e iv e d 05 /0 1/ 2030 $ 50 0. 00",
      "Pri nc i pa l $ 40 0. 00",
      "In te r e st $ 1 00 .00",
    );
    expect(result).toMatchObject({
      ok: true,
      records: { items: [{ loanId: "5678", principalCents: 40_000n }] },
    });
  });

  test("accepts a first statement, but not a payment it cannot read", () => {
    expect(audiResult("Pa ym en t s Ma de * * 0")).toMatchObject({
      ok: true,
      records: { items: [] },
    });
    expect(audiResult("Pa ym en t s Ma de * * 1")).toMatchObject({
      error: { code: "unrecognized_layout" },
    });
  });

  test("checks a PenFed payment against the fall in balance", () => {
    expect(records("penfed", penfedStatement("9,750.00"))).toMatchObject([
      { date: "2030-05-15", paymentAmountCents: 30_000n, loanId: "2022" },
    ]);
    expect(errorCode("penfed", penfedStatement("9,700.00"))).toBe(
      "inconsistent_figures",
    );
  });
});

test("names why a file cannot be read", () => {
  expect(errorCode("usaa", { format: "pdf", pages: [[]] })).toBe("no_text");
  expect(errorCode("usaa", textFile("a,b"))).toBe("wrong_format");
  expect(errorCode("venmo", pdf(["a"]))).toBe("wrong_format");
  expect(errorCode("venmo", textFile('a,"b'))).toBe("wrong_format");
  expect(errorCode("costco", textFile("not json"))).toBe("wrong_format");
  for (const kind of ["schwab-equity", "schwab-brokerage", "venmo"] as const) {
    expect(errorCode(kind, textFile("a,b"))).toBe("unrecognized_layout");
  }
  for (const kind of ["payslip", "costco", "penfed"] as const) {
    expect(errorCode(kind, pdf(["Hello"]))).toBe("unrecognized_layout");
  }
});
