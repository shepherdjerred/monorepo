import { describe, expect, it } from "vitest";
import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import type {
  EnrichmentEmailInput,
  EnrichmentTransactionInput,
} from "@shepherdjerred/finance/enrichment/types.ts";
import {
  buildAmazonSplits,
  matchAmazonTransactions,
  parseAmazonEmail,
  selectAmazonItemsForCharge,
} from "./amazon.ts";
import {
  buildAppleSplits,
  matchAppleTransactions,
  parseAppleEmail,
  parseAppleReceiptText,
} from "./apple.ts";
import {
  buildCostcoSplits,
  matchCostcoTransactions,
  parseCostcoEmail,
} from "./costco.ts";
import {
  buildLoanSplits,
  matchLoanTransactions,
  parseAudiFinancialStatementText,
  parseEdfinancialCsv,
  parseLoanStatementEmail,
} from "./loan-statement.ts";
import {
  matchSchwabVestTransactions,
  parseSchwabEquityCsv,
  parseSchwabEquityEmail,
} from "./schwab-equity.ts";
import {
  buildUsaaSplits,
  matchUsaaTransactions,
  parseUsaaEmail,
} from "./usaa.ts";
import { matchVenmoTransactions, parseVenmoEmail } from "./venmo.ts";
import {
  matchWorkdayPayslips,
  parseWorkdayPayslipEmail,
} from "./workday-payslip.ts";

describe("Costco extractor", () => {
  it("parses warehouse receipt with instant savings & tax and conserves exact split sum", () => {
    const email: EnrichmentEmailInput = {
      id: "email-costco-1",
      subject: "Your Costco Warehouse Receipt",
      fromAddress: "receipts@costco.com",
      receivedAt: new Date("2026-03-10T18:00:00Z"),
      excerptText: "",
      rawBody: [
        "Costco Wholesale Warehouse",
        "Receipt #WH-987654",
        "Date: 03/10/2026",
        "104215 KS ORGANIC EGGS 24CT 8.99 E",
        "441209 PAPER TOWELS 12PK 22.99 A",
        "441209 Instant Savings -3.00",
        "772011 OLIVE OIL 2L 19.49 E",
        "Subtotal: $48.47",
        "Tax: $2.05",
        "Total: $50.52",
      ].join("\n"),
    };

    const receipt = parseCostcoEmail(email);
    expect(receipt).not.toBeNull();
    expect(receipt?.orderId).toBe("WH-987654");
    expect(receipt?.source).toBe("warehouse");
    expect(receipt?.items).toHaveLength(3);
    expect(receipt?.items[1]?.discountCents).toBe(-300n);
    expect(receipt?.items[1]?.netPriceCents).toBe(1999n);
    expect(receipt?.totalCents).toBe(5052n);

    const tx: EnrichmentTransactionInput = {
      id: "tx-costco-1",
      date: "2026-03-11",
      amountCents: -5052n,
      merchant: "COSTCO WHSE #0101",
      accountName: "Visa Rewards",
      status: "posted",
    };

    const matches = matchCostcoTransactions(
      [tx],
      receipt === null ? [] : [receipt],
    );
    expect(matches).toHaveLength(1);
    const splits = matches[0]?.splits ?? [];
    expect(splits).toHaveLength(3);
    expect(sumCents(splits.map((s) => s.amountCents))).toBe(tx.amountCents);
    for (const split of splits) {
      expect(split.amountCents < 0n).toBe(true);
    }

    // Also verify indivisible prime-cent total conservation
    if (receipt !== null) {
      const primeSplits = buildCostcoSplits(-10_007n, receipt);
      expect(sumCents(primeSplits.map((s) => s.amountCents))).toBe(-10_007n);
    }
  });
});

describe("Amazon extractor", () => {
  it("parses multi-item order email and allocates splits summing exactly to transaction", () => {
    const email: EnrichmentEmailInput = {
      id: "email-amzn-1",
      subject: "Your Amazon.com order #111-2222222-3333333 has shipped",
      fromAddress: "shipment-tracking@amazon.com",
      receivedAt: "2026-04-02T14:00:00Z",
      excerptText: "",
      rawBody: [
        "Order #111-2222222-3333333",
        "Placed on April 1, 2026",
        "USB-C Braided Cable 2-Pack - $14.99",
        "Ceramic Pour-Over Coffee Dripper - $28.50",
        "Microfiber Cleaning Cloths - $11.25",
        "Subtotal: $54.74",
        "Estimated Tax: $5.58",
        "Order Total: $60.32",
      ].join("\n"),
    };

    const order = parseAmazonEmail(email);
    expect(order).not.toBeNull();
    expect(order?.orderId).toBe("111-2222222-3333333");
    expect(order?.items).toHaveLength(3);
    expect(order?.totalCents).toBe(6032n);

    const tx: EnrichmentTransactionInput = {
      id: "tx-amzn-1",
      date: "2026-04-02",
      amountCents: -6032n,
      merchant: "AMZN Mktp US*1A2B3C",
      accountName: "Prime Visa",
      status: "posted",
    };

    const matches = matchAmazonTransactions(
      [tx],
      order === null ? [] : [order],
    );
    expect(matches).toHaveLength(1);
    const splits = matches[0]?.splits ?? [];
    expect(splits).toHaveLength(3);
    expect(sumCents(splits.map((s) => s.amountCents))).toBe(-6032n);
  });

  it("attributes partial-shipment charge to unique item subset under WA sales tax band", () => {
    const order = {
      orderId: "111-9999999-0000001",
      date: "2026-04-05",
      totalCents: 11_025n,
      items: [
        { title: "Desk Lamp", priceCents: 6000n, quantity: 1 },
        { title: "Notebook Pack", priceCents: 4000n, quantity: 1 },
      ],
      charges: [
        { date: "2026-04-06", amountCents: 6615n }, // $60.00 + 10.25% WA tax
        { date: "2026-04-07", amountCents: 4410n }, // $40.00 + 10.25% WA tax
      ],
    };

    const subset1 = selectAmazonItemsForCharge(order, 6615n);
    expect(subset1.map((i) => i.title)).toEqual(["Desk Lamp"]);

    const subset2 = selectAmazonItemsForCharge(order, 4410n);
    expect(subset2.map((i) => i.title)).toEqual(["Notebook Pack"]);

    const splits = buildAmazonSplits(-11_025n, order.items);
    expect(sumCents(splits.map((s) => s.amountCents))).toBe(-11_025n);
  });
});

describe("USAA extractor", () => {
  it("parses auto + renters statement and allocates remainder proportionally with exact sum", () => {
    const email: EnrichmentEmailInput = {
      id: "email-usaa-1",
      subject: "Your USAA Auto and Property Insurance Statement",
      fromAddress: "documents@usaa.com",
      receivedAt: "2026-02-20T08:00:00Z",
      excerptText: "",
      rawBody: [
        "Statement Date: 02/20/2026",
        "Draft Amount on Mar. 7 th   $253.99",
        "WA Auto 0001  01/15/26 to 07/15/26  1,200.00  200.00",
        "WA Renters Insurance 001  07/21/25 to 07/21/26  300.00  50.00",
      ].join("\n"),
    };

    const stmt = parseUsaaEmail(email);
    expect(stmt).not.toBeNull();
    expect(stmt?.draftDate).toBe("2026-03-07");
    expect(stmt?.totalAmountCents).toBe(25_399n);
    expect(stmt?.autoAmountCents).toBe(20_000n);
    expect(stmt?.rentersAmountCents).toBe(5000n);

    const tx: EnrichmentTransactionInput = {
      id: "tx-usaa-1",
      date: "2026-03-08",
      amountCents: -25_399n,
      merchant: "USAA P&C AUTOPAY",
      accountName: "Checking",
      status: "posted",
    };

    const matches = matchUsaaTransactions([tx], stmt === null ? [] : [stmt]);
    expect(matches).toHaveLength(1);
    const splits = matches[0]?.splits ?? [];
    expect(splits).toHaveLength(2);
    expect(sumCents(splits.map((s) => s.amountCents))).toBe(-25_399n);
    expect(splits[0]?.category).toBe("Auto Insurance");
    expect(splits[1]?.category).toBe("Renters Insurance");

    if (stmt !== null) {
      expect(
        sumCents(buildUsaaSplits(-25_000n, stmt).map((s) => s.amountCents)),
      ).toBe(-25_000n);
    }
  });
});

describe("Venmo extractor", () => {
  it("parses sent and received P2P emails and skips transfer-categorized rows", () => {
    const sentEmail: EnrichmentEmailInput = {
      id: "email-venmo-1",
      subject: "You paid Alex Rivera $42.50",
      fromAddress: "venmo@venmo.com",
      receivedAt: "2026-05-03T19:20:00Z",
      excerptText: "Note: Ramen dinner split\nTransaction ID: VNM-1002003",
    };
    const receivedEmail: EnrichmentEmailInput = {
      id: "email-venmo-2",
      subject: "Sam Patel paid you $18.00",
      fromAddress: "venmo@venmo.com",
      receivedAt: "2026-05-04T10:15:00Z",
      excerptText: "Note: Concert parking\nTransaction ID: VNM-1002004",
    };

    const p1 = parseVenmoEmail(sentEmail);
    const p2 = parseVenmoEmail(receivedEmail);
    expect(p1?.direction).toBe("sent");
    expect(p1?.amountCents).toBe(-4250n);
    expect(p1?.memo).toBe("Ramen dinner split");
    expect(p2?.direction).toBe("received");
    expect(p2?.amountCents).toBe(1800n);

    const txs: EnrichmentTransactionInput[] = [
      {
        id: "tx-venmo-1",
        date: "2026-05-04",
        amountCents: -4250n,
        merchant: "VENMO PAYMENT",
        accountName: "Checking",
        status: "posted",
      },
      {
        id: "tx-venmo-transfer",
        date: "2026-05-04",
        amountCents: 1800n,
        merchant: "VENMO CASHOUT",
        accountName: "Checking",
        category: "Transfer",
        categoryType: "transfer",
        status: "posted",
      },
    ];

    const matches = matchVenmoTransactions(
      txs,
      [p1, p2].filter((p) => p !== null),
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]?.transactionId).toBe("tx-venmo-1");
    expect(matches[0]?.proposedMerchant).toBe("Venmo — Alex Rivera");
    expect(matches[0]?.note).toContain("Ramen dinner split");
  });
});

describe("Apple extractor", () => {
  it("parses colon-labelled, flat single-line, and subscription renewal layouts", () => {
    const renewal = parseAppleReceiptText(
      [
        "Receipt August 30, 2026",
        "ORDER ID: MK8829104X",
        "iCloud+ with 2 TB of Storage $9.99",
        "Renews September 30, 2026",
        "Subtotal: $9.99",
        "Tax: $1.02",
      ].join("\n"),
      { emailId: "email-apple-1" },
    );
    expect(renewal?.orderId).toBe("MK8829104X");
    expect(renewal?.date).toBe("2026-08-30");
    expect(renewal?.totalCents).toBe(1101n);
    expect(renewal?.items[0]?.isSubscription).toBe(true);

    const flat = parseAppleReceiptText(
      "ORDER ID MJ11223344 DATE Aug 11, 2026 DOCUMENT NO. 998877 App Store Apple One (Monthly) Renews Sep 11, 2026 $19.95 App Store Pro Camera App Alex's iPhone $4.99 TOTAL $27.49",
      { emailId: "email-apple-2" },
    );
    expect(flat?.items).toHaveLength(2);
    expect(flat?.totalCents).toBe(2749n);

    if (flat !== null) {
      const splits = buildAppleSplits(-2749n, flat);
      expect(splits).toHaveLength(2);
      expect(sumCents(splits.map((s) => s.amountCents))).toBe(-2749n);
    }

    const email: EnrichmentEmailInput = {
      id: "email-apple-3",
      subject: "Your receipt from Apple.",
      fromAddress: "no_reply@email.apple.com",
      receivedAt: "2026-08-30T12:00:00Z",
      excerptText: [
        "Receipt August 30, 2026",
        "ORDER ID: MK8829104X",
        "iCloud+ with 2 TB of Storage $9.99",
        "Renews September 30, 2026",
        "Subtotal: $9.99",
        "Tax: $1.02",
      ].join("\n"),
    };
    const parsed = parseAppleEmail(email);
    const matches = matchAppleTransactions(
      [
        {
          id: "tx-apple-1",
          date: "2026-09-02",
          amountCents: -1101n,
          merchant: "APPLE.COM/BILL",
          accountName: "Apple Card",
          status: "posted",
        },
      ],
      parsed === null ? [] : [parsed],
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]?.proposedCategory).toBe("Subscriptions");
  });
});

describe("Workday Payslip extractor (WA-only)", () => {
  it("parses WA payroll deductions with 0% state income tax, WA PFML, and WA Cares Fund", () => {
    const email: EnrichmentEmailInput = {
      id: "email-wd-1",
      subject: "Workday Payslip Available",
      fromAddress: "payroll@example-corp.test",
      receivedAt: "2026-06-15T07:00:00Z",
      excerptText: "",
      rawBody: [
        "Pay Period Begin  Pay Period End  Check Date",
        "06/01/2026  06/15/2026  06/15/2026",
        "Current  80.00  8,500.00  1,150.00  2,145.30  650.00  4,554.70",
        "Federal Withholding  1,450.00  15,950.00",
        "OASDI  527.00  5,797.00",
        "Medicare  123.25  1,355.75",
        "WA PFML  24.65  271.15",
        "WA Cares Fund  20.40  224.40",
        "401(k) Pre-Tax  750.00  8,250.00",
        "401(k) Roth  250.00  2,750.00",
        "HSA Contribution  150.00  1,650.00",
        "ESPP Contribution  400.00  4,400.00",
      ].join("\n"),
    };

    const payslip = parseWorkdayPayslipEmail(email);
    expect(payslip).not.toBeNull();
    expect(payslip?.state).toBe("WA");
    expect(payslip?.stateIncomeTaxCents).toBe(0n);
    expect(payslip?.grossPayCents).toBe(850_000n);
    expect(payslip?.netPayCents).toBe(455_470n);
    expect(payslip?.federalTaxCents).toBe(145_000n);
    expect(payslip?.socialSecurityCents).toBe(52_700n);
    expect(payslip?.medicareCents).toBe(12_325n);
    expect(payslip?.waPfmlCents).toBe(2465n);
    expect(payslip?.waCaresCents).toBe(2040n);
    expect(payslip?.retirement401kPreTaxCents).toBe(75_000n);
    expect(payslip?.retirement401kRothCents).toBe(25_000n);
    expect(payslip?.hsaCents).toBe(15_000n);
    expect(payslip?.esppCents).toBe(40_000n);

    const tx: EnrichmentTransactionInput = {
      id: "tx-pay-1",
      date: "2026-06-15",
      amountCents: 455_470n,
      merchant: "ACME CORP PAYROLL DIRECT DEPOSIT",
      accountName: "Checking",
      categoryType: "income",
      status: "posted",
    };

    const matches = matchWorkdayPayslips(
      [tx],
      payslip === null ? [] : [payslip],
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]?.splits).toBeUndefined();
    expect(matches[0]?.note).toContain("WA Tax $0.00");
    expect(matches[0]?.note).toContain("WA PFML $24.65");
    expect(matches[0]?.note).toContain("WA Cares $20.40");
  });
});

describe("Schwab Equity RSU extractor", () => {
  it("parses RSU release email and Equity Award Center CSV and matches vest transaction", () => {
    const email: EnrichmentEmailInput = {
      id: "email-schwab-1",
      subject: "Schwab Equity Award Center: RSU Release Confirmation",
      fromAddress: "alerts@schwab.com",
      receivedAt: "2026-06-20T16:00:00Z",
      excerptText: [
        "Symbol: ACME",
        "Grant ID: GRT-2024-09",
        "Vest Date: 06/20/2026",
        "Shares Vested: 200",
        "Fair Market Value: $42.50",
        "Shares Withheld for Taxes: 62",
        "Net Shares Deposited: 138",
        "Total Taxes Withheld: $2,635.00",
      ].join("\n"),
    };

    const vest = parseSchwabEquityEmail(email);
    expect(vest).not.toBeNull();
    expect(vest?.symbol).toBe("ACME");
    expect(vest?.grantId).toBe("GRT-2024-09");
    expect(vest?.sharesVested).toBe(200);
    expect(vest?.fmvCents).toBe(4250n);
    expect(vest?.grossValueCents).toBe(850_000n);
    expect(vest?.sharesWithheld).toBe(62);
    expect(vest?.netShares).toBe(138);
    expect(vest?.taxesWithheldCents).toBe(263_500n);

    const csv = [
      "Date,Action,Symbol,Description,Quantity,Price,Fees,Amount,AwardDate,AwardId,FMV,PurchasePrice,SharesWithheld,NetShares,Taxes",
      "06/20/2026,Lapse,ACME,Restricted Stock Lapse,100,,,,",
      ",,,,,,,,01/15/2024,GRT-2024-01,$42.50,,31,69,$1,317.50",
    ].join("\n");
    const csvVests = parseSchwabEquityCsv(csv);
    expect(csvVests).toHaveLength(1);
    expect(csvVests[0]?.netShares).toBe(69);

    const tx: EnrichmentTransactionInput = {
      id: "tx-rsu-1",
      date: "2026-06-20",
      amountCents: 0n,
      merchant: "Charles Schwab RSU Lapse",
      accountName: "Schwab Stock Plan",
      status: "posted",
    };

    const matches = matchSchwabVestTransactions(
      [tx],
      vest === null ? [] : [vest],
    );
    expect(matches).toHaveLength(1);
    expect(matches[0]?.note).toContain("200 vested @ $42.50");
    expect(matches[0]?.note).toContain("138 net shares");
  });
});

describe("Loan Statement extractor (Audi Financial + Edfinancial)", () => {
  it("parses Type3 glyph-spaced Audi Financial text and conserves exact P&I split sum", () => {
    const glyphText = [
      "A c c o u n t  N u m b e r : 0 0 0 0 1 2 3 4 5 6",
      "Pa ym en t Re c e iv e d 0 8 /0 1 /2 0 2 6 $ 1, 2 5 0. 5 0",
      "P r i n c i p a l $ 7 5 0. 3 0",
      "I n t e r e s t $ 5 0 0. 2 0",
      "C u r r e n t B a l a n c e * * $ 2 5, 0 0 0. 0 0",
    ].join("\n");

    const stmt = parseAudiFinancialStatementText(glyphText);
    expect(stmt).not.toBeNull();
    expect(stmt?.servicer).toBe("audi-financial");
    expect(stmt?.principalCents).toBe(75_030n);
    expect(stmt?.interestCents).toBe(50_020n);
    expect(stmt?.paymentAmountCents).toBe(125_050n);

    if (stmt !== null) {
      const splits = buildLoanSplits(-125_050n, stmt);
      expect(splits).toHaveLength(2);
      expect(sumCents(splits.map((s) => s.amountCents))).toBe(-125_050n);
      expect(splits[0]?.amountCents).toBe(-75_030n);
      expect(splits[1]?.amountCents).toBe(-50_020n);
    }
  });

  it("parses Edfinancial CSV with HTML doctype & same-day reversal netting, and email statements", () => {
    const csv = [
      "<!DOCTYPE html>Date,Description,Principal,Interest,Fees,Total",
      '01/10/2025,DISBURSEMENT,"$10,000.00",$0.00,$0.00,"$10,000.00"',
      "07/20/2026,PAYMENT,-$100.00,-$100.00,$0.00,-$200.00",
      "07/20/2026,PAYMENT,$100.00,$100.00,$0.00,$200.00",
      "07/20/2026,PAYMENT,-$110.25,-$89.75,$0.00,-$200.00",
    ].join("\n");

    const csvStmts = parseEdfinancialCsv(csv);
    expect(csvStmts).toHaveLength(1);
    expect(csvStmts[0]?.principalCents).toBe(11_025n);
    expect(csvStmts[0]?.interestCents).toBe(8975n);
    expect(csvStmts[0]?.paymentAmountCents).toBe(20_000n);
    expect(csvStmts[0]?.balanceAfterCents).toBe(988_975n);

    const email: EnrichmentEmailInput = {
      id: "email-edf-1",
      subject: "Edfinancial Payment Confirmation",
      fromAddress: "noreply@edfinancial.com",
      receivedAt: "2026-07-20T09:00:00Z",
      excerptText: [
        "Payment Date: 07/20/2026",
        "Total Payment: $200.00",
        "Applied to Principal: $110.25",
        "Applied to Interest: $89.75",
        "Remaining Balance: $9,889.75",
      ].join("\n"),
    };

    const emailStmt = parseLoanStatementEmail(email);
    expect(emailStmt).not.toBeNull();

    const tx: EnrichmentTransactionInput = {
      id: "tx-edf-1",
      date: "2026-07-21",
      amountCents: -20_000n,
      merchant: "EDFINANCIAL SVCS ACH",
      accountName: "Checking",
      status: "posted",
    };

    const matches = matchLoanTransactions(
      [tx],
      emailStmt === null ? [] : [emailStmt],
    );
    expect(matches).toHaveLength(1);
    expect(sumCents((matches[0]?.splits ?? []).map((s) => s.amountCents))).toBe(
      -20_000n,
    );
  });

  it("rejects mismatched principal + interest totals loudly", () => {
    const broken = [
      "Payment Received 08/01/2026 $500.00",
      "Principal $300.00",
      "Interest $150.00",
    ].join("\n");
    expect(() => parseAudiFinancialStatementText(broken)).toThrow(/!=/);
  });
});
