import { describe, expect, it } from "vitest";
import { sumCents } from "@shepherdjerred/finance/engine/money.ts";
import { runEnrichmentPipeline } from "./pipeline.ts";
import type {
  CategoryOption,
  EnrichmentEmailInput,
  EnrichmentTransactionInput,
  LlmCategorizerPort,
} from "./types.ts";

const CATEGORIES: readonly CategoryOption[] = [
  { id: "cat-groceries", name: "Groceries", type: "expense" },
  { id: "cat-shopping", name: "Shopping", type: "expense" },
  { id: "cat-insurance", name: "Insurance", type: "expense" },
  { id: "cat-subscriptions", name: "Subscriptions", type: "expense" },
  { id: "cat-paychecks", name: "Paychecks", type: "income" },
  { id: "cat-transfer", name: "Transfer", type: "transfer" },
];

describe("runEnrichmentPipeline", () => {
  it("orchestrates vendor matching, exact splits, Tier 1->2->3 categorization, and summary stats", async () => {
    const transactions: EnrichmentTransactionInput[] = [
      {
        id: "tx-1",
        date: "2026-06-11",
        amountCents: -5052n,
        merchant: "COSTCO WHSE #0101",
        accountName: "Visa Rewards",
        status: "posted",
      },
      {
        id: "tx-2",
        date: "2026-06-15",
        amountCents: 455_470n,
        merchant: "ACME CORP PAYROLL",
        accountName: "Checking",
        categoryType: "income",
        status: "posted",
      },
      {
        id: "tx-3",
        date: "2026-06-16",
        amountCents: -1999n,
        merchant: "LOCAL HARDWARE STORE",
        accountName: "Visa Rewards",
        status: "posted",
      },
      {
        id: "tx-4",
        date: "2026-06-17",
        amountCents: -3200n,
        merchant: "BRAND NEW VENDOR",
        accountName: "Visa Rewards",
        status: "posted",
      },
    ];

    const emails: EnrichmentEmailInput[] = [
      {
        id: "em-costco",
        subject: "Your Costco Warehouse Receipt",
        fromAddress: "receipts@costco.com",
        receivedAt: "2026-06-10T18:00:00Z",
        excerptText: "",
        rawBody: [
          "Costco Wholesale Warehouse",
          "Receipt #WH-112233",
          "Date: 06/10/2026",
          "104215 KS EGGS 8.99 E",
          "441209 PAPER TOWELS 22.99 A",
          "441209 Instant Savings -3.00",
          "772011 OLIVE OIL 19.49 E",
          "Subtotal: $48.47",
          "Tax: $2.05",
          "Total: $50.52",
        ].join("\n"),
      },
      {
        id: "em-workday",
        subject: "Workday Payslip",
        fromAddress: "example@myworkday.com",
        receivedAt: "2026-06-15T07:00:00Z",
        excerptText: [
          "Pay Period Begin  Pay Period End  Check Date",
          "06/01/2026  06/15/2026  06/15/2026",
          "Current  80.00  8,500.00  1,150.00  2,145.30  650.00  4,554.70",
          "Federal Withholding  1,450.00  15,950.00",
          "OASDI  527.00  5,797.00",
          "Medicare  123.25  1,355.75",
          "WA PFML  24.65  271.15",
          "WA Cares Fund  20.40  224.40",
        ].join("\n"),
      },
    ];

    const llmCategorizer: LlmCategorizerPort = {
      categorize: async () => ({
        category: "Shopping",
        confidence: 0.78,
        reasoning: "Unseen merchant looks like general retail",
      }),
    };

    const result = await runEnrichmentPipeline({
      transactions,
      emails,
      categories: CATEGORIES,
      hintsText: "merchant:Costco => Groceries",
      history: [
        {
          merchant: "LOCAL HARDWARE STORE",
          category: "Shopping",
          approved: true,
        },
        {
          merchant: "LOCAL HARDWARE STORE",
          category: "Shopping",
          approved: true,
        },
      ],
      llmCategorizer,
      autoApproveThreshold: 0.9,
    });

    expect(result.proposals).toHaveLength(4);

    const [p1, p2, p3, p4] = result.proposals;

    // tx-1: Costco vendor match + Tier 1 hint + exact split conservation
    expect(p1).toMatchObject({
      vendor: "costco",
      sourceTruth: true,
      tier: 1,
      proposedCategory: "Groceries",
      status: "auto_approved",
    });
    expect(sumCents((p1?.splits ?? []).map((s) => s.amountCents))).toBe(-5052n);

    // tx-2: Workday WA payslip match (no split)
    expect(p2).toMatchObject({
      vendor: "workday-payslip",
      sourceTruth: true,
      proposedCategory: "Paychecks",
    });
    expect(p2?.splits).toBeUndefined();
    expect(p2?.note).toContain("WA Tax $0.00");

    // tx-3: Tier 2 historical memory match
    expect(p3).toMatchObject({
      vendor: null,
      tier: 2,
      proposedCategory: "Shopping",
      status: "auto_approved",
    });

    // tx-4: Tier 3 LLM fallback below 0.90 stays in review
    expect(p4).toMatchObject({
      vendor: null,
      tier: 3,
      proposedCategory: "Shopping",
      status: "review",
    });

    expect(result.summary).toEqual({
      totalTransactions: 4,
      vendorMatchedCount: 2,
      byVendor: { costco: 1, "workday-payslip": 1 },
      byTier: { 1: 1, 2: 1, 3: 1 },
      autoApprovedCount: 3,
      reviewCount: 1,
      splitCount: 1,
      transferGuardBlockedCount: 0,
    });
  });
});
