import { describe, expect, it, vi } from "vitest";
import type { CategorizationRuleDef } from "@shepherdjerred/finance/engine/hints-parser.ts";
import { categorizeTransaction } from "./categorizer.ts";
import { HistoricalMemoryIndex } from "./memory.ts";
import type {
  CategoryOption,
  EnrichmentTransactionInput,
  LlmCategorizerPort,
} from "./types.ts";

const CATEGORIES: readonly CategoryOption[] = [
  { id: "cat-groceries", name: "Groceries", type: "expense" },
  { id: "cat-dining", name: "Dining & Drinks", type: "expense" },
  { id: "cat-shopping", name: "Shopping", type: "expense" },
  { id: "cat-transfer", name: "Transfer", type: "transfer" },
  { id: "cat-income", name: "Paychecks", type: "income" },
];

/** A model that always gives this answer. */
const answering = (category: string): LlmCategorizerPort => ({
  categorize: () =>
    Promise.resolve({ category, confidence: 0.97, reasoning: "Because." }),
});

describe("3-Tier categorizer precedence and Transfer Guard", () => {
  it("prefers Tier 1 deterministic rules over Tier 2 memory and Tier 3 LLM", async () => {
    const rules: readonly CategorizationRuleDef[] = [
      {
        id: "rule-tj",
        name: "Trader Joe's Groceries",
        priority: 10,
        isEnabled: true,
        matchField: "merchant",
        matchOperator: "contains",
        matchPattern: "trader joe",
        targetCategoryId: "cat-groceries",
        addTags: ["essential"],
      },
    ];

    const memory = new HistoricalMemoryIndex([
      { merchant: "Trader Joe's", category: "Shopping", approved: true },
      { merchant: "Trader Joe's", category: "Shopping", approved: true },
    ]);

    const categorizeSpy = vi.fn(async () => ({
      category: "Dining & Drinks",
      confidence: 0.99,
      reasoning: "LLM guess",
    }));
    const llm: LlmCategorizerPort = {
      categorize: categorizeSpy,
    };

    const tx: EnrichmentTransactionInput = {
      id: "tx-1",
      date: "2026-05-01",
      amountCents: -6420n,
      merchant: "TRADER JOE'S #142",
      accountName: "Visa",
      status: "posted",
    };

    const decision = await categorizeTransaction(tx, {
      rules,
      categories: CATEGORIES,
      memory,
      llmCategorizer: llm,
    });

    expect(decision.tier).toBe(1);
    expect(decision.category).toBe("Groceries");
    expect(decision.status).toBe("auto_approved");
    expect(decision.tags).toEqual(["essential"]);
    expect(categorizeSpy).not.toHaveBeenCalled();
  });

  it("evaluates hints.txt rules in Tier 1", async () => {
    const tx: EnrichmentTransactionInput = {
      id: "tx-hint-1",
      date: "2026-05-02",
      amountCents: -1450n,
      merchant: "Local Coffee Roasters",
      accountName: "Visa",
      status: "posted",
    };

    const decision = await categorizeTransaction(tx, {
      hintsText:
        "# human hints\nmerchant:Local Coffee => Dining & Drinks [coffee]",
      categories: CATEGORIES,
    });

    expect(decision.tier).toBe(1);
    expect(decision.category).toBe("Dining & Drinks");
    expect(decision.tags).toEqual(["coffee"]);
    expect(decision.status).toBe("auto_approved");
  });

  it("falls through to Tier 2 historical memory when no Tier 1 rule matches", async () => {
    const memory = new HistoricalMemoryIndex([
      {
        merchant: "Neighborhood Bakery",
        category: "Dining & Drinks",
        approved: true,
      },
      {
        merchant: "Neighborhood Bakery",
        category: "Dining & Drinks",
        approved: true,
      },
      {
        merchant: "Neighborhood Bakery",
        category: "Dining & Drinks",
        approved: true,
      },
      // Unapproved rows are ignored
      {
        merchant: "Neighborhood Bakery",
        category: "Shopping",
        approved: false,
      },
    ]);

    const categorizeSpy = vi.fn(async () => null);
    const llm: LlmCategorizerPort = {
      categorize: categorizeSpy,
    };

    const tx: EnrichmentTransactionInput = {
      id: "tx-mem-1",
      date: "2026-05-03",
      amountCents: -980n,
      merchant: "NEIGHBORHOOD BAKERY",
      accountName: "Visa",
      status: "posted",
    };

    const decision = await categorizeTransaction(tx, {
      categories: CATEGORIES,
      memory,
      llmCategorizer: llm,
    });

    expect(decision.tier).toBe(2);
    expect(decision.category).toBe("Dining & Drinks");
    expect(decision.confidence).toBeGreaterThanOrEqual(0.9);
    expect(decision.status).toBe("auto_approved");
    expect(categorizeSpy).not.toHaveBeenCalled();
  });

  it("falls through to Tier 3 LLM and enforces auto-approve confidence threshold (0.90)", async () => {
    const tx: EnrichmentTransactionInput = {
      id: "tx-llm-1",
      date: "2026-05-04",
      amountCents: -4500n,
      merchant: "UNKNOWN SHOP #88",
      accountName: "Visa",
      status: "posted",
    };

    const lowConfLlm: LlmCategorizerPort = {
      categorize: async () => ({
        category: "Shopping",
        confidence: 0.82,
        reasoning: "Likely retail purchase",
      }),
    };

    const lowDecision = await categorizeTransaction(tx, {
      categories: CATEGORIES,
      llmCategorizer: lowConfLlm,
    });
    expect(lowDecision.tier).toBe(3);
    expect(lowDecision.category).toBe("Shopping");
    expect(lowDecision.status).toBe("review");

    const highConfLlm: LlmCategorizerPort = {
      categorize: async () => ({
        category: "Shopping",
        merchant: "Clean Shop Name",
        confidence: 0.95,
        reasoning: "Exact receipt item match",
      }),
    };

    const highDecision = await categorizeTransaction(tx, {
      categories: CATEGORIES,
      llmCategorizer: highConfLlm,
    });
    expect(highDecision.tier).toBe(3);
    expect(highDecision.merchant).toBe("Clean Shop Name");
    expect(highDecision.status).toBe("auto_approved");
  });
});

describe("3-Tier categorizer Transfer Guard", () => {
  it("enforces Transfer Guard across Tier 1, Tier 2, and Tier 3 (never flips transfer <-> expense)", async () => {
    const transferTx: EnrichmentTransactionInput = {
      id: "tx-guard-1",
      date: "2026-05-05",
      amountCents: -50_000n,
      merchant: "CARD AUTOPAY",
      accountName: "Checking",
      category: "Transfer",
      categoryId: "cat-transfer",
      categoryType: "transfer",
      status: "posted",
    };

    // Tier 1 attempt to flip transfer -> expense
    const tier1 = await categorizeTransaction(transferTx, {
      rules: [
        {
          id: "rule-bad-flip",
          name: "Bad flip",
          priority: 1,
          isEnabled: true,
          matchField: "merchant",
          matchOperator: "contains",
          matchPattern: "autopay",
          targetCategoryId: "cat-shopping",
        },
      ],
      categories: CATEGORIES,
    });
    expect(tier1.blockedByTransferGuard).toHaveLength(1);
    expect(tier1.category).toBe("Transfer");
    expect(tier1.status).toBe("review");

    // Tier 2 attempt to flip transfer -> expense
    const memory = new HistoricalMemoryIndex([
      { merchant: "CARD AUTOPAY", category: "Shopping", approved: true },
      { merchant: "CARD AUTOPAY", category: "Shopping", approved: true },
    ]);
    const tier2 = await categorizeTransaction(transferTx, {
      categories: CATEGORIES,
      memory,
    });
    expect(tier2.blockedByTransferGuard).toHaveLength(1);
    expect(tier2.category).toBeUndefined();
    expect(tier2.status).toBe("review");

    // Tier 3 attempt to flip transfer -> expense
    const tier3 = await categorizeTransaction(transferTx, {
      categories: CATEGORIES,
      llmCategorizer: {
        categorize: async () => ({
          category: "Shopping",
          confidence: 0.99,
          reasoning: "Mistakenly classified payment as shopping",
        }),
      },
    });
    expect(tier3.blockedByTransferGuard).toHaveLength(1);
    expect(tier3.category).toBeUndefined();
    expect(tier3.status).toBe("review");
  });

  describe("a loan payment's interest", () => {
    const categories: readonly CategoryOption[] = [
      { id: "interest", name: "Loan Interest", type: "expense" },
      { id: "principal", name: "Loan Repayment", type: "expense" },
    ];
    const interest: EnrichmentTransactionInput = {
      id: "tx-interest",
      date: "2030-05-01",
      amountCents: -3200n,
      merchant: "Example Lender",
      category: "Loan Interest",
      categoryId: "interest",
      accountName: "Checking",
      status: "review",
    };
    const memory = new HistoricalMemoryIndex(
      Array.from({ length: 3 }, () => ({
        merchant: "Example Lender",
        category: "Loan Repayment",
        approved: true,
      })),
    );

    it("is not refiled as principal from the lender's history", async () => {
      const decision = await categorizeTransaction(interest, {
        categories,
        memory,
        llmCategorizer: answering("Loan Interest"),
      });
      expect(decision).toMatchObject({
        tier: 3,
        category: "Loan Interest",
        status: "auto_approved",
      });
    });

    it("is not refiled as principal by a rule about the lender", async () => {
      const decision = await categorizeTransaction(interest, {
        categories: [
          ...categories,
          { id: "auto", name: "Auto Payment", type: "expense" },
        ],
        hintsText: "Example Lender => Auto Payment",
      });
      expect(decision).toMatchObject({
        tier: 1,
        category: "Loan Interest",
        suggestedCategory: "Auto Payment",
        status: "review",
      });
      expect(decision.reasoning).toBe(
        "Looks like Auto Payment, which would change this from expense to debt payment. One of your rules covers it.",
      );
    });

    it("only suggests principal when the model proposes it", async () => {
      const decision = await categorizeTransaction(interest, {
        categories,
        memory,
        llmCategorizer: answering("Loan Repayment"),
      });
      expect(decision).toMatchObject({
        status: "review",
        suggestedCategory: "Loan Repayment",
        blockedByTransferGuard: [
          { fromType: "expense", toType: "debt payment" },
        ],
      });
      expect(decision.category).toBeUndefined();
    });
  });
});

describe("a category that is already there", () => {
  const rent: EnrichmentTransactionInput = {
    id: "tx-pet-rent",
    date: "2030-04-02",
    amountCents: -10_000n,
    merchant: "Example Rent Portal",
    accountName: "Checking",
    category: "Groceries",
    categoryId: "cat-groceries",
    categoryType: "expense",
    status: "review",
  };
  const memory = new HistoricalMemoryIndex(
    Array.from({ length: 8 }, () => ({
      merchant: "Example Rent Portal",
      category: "Shopping",
      approved: true,
    })),
  );

  it.each([
    ["history", { memory }],
    ["the model", { llmCategorizer: answering("Shopping") }],
  ])("is only questioned, not changed, by %s", async (_name, source) => {
    const decision = await categorizeTransaction(rent, {
      categories: CATEGORIES,
      ...source,
    });
    expect(decision).toMatchObject({
      status: "review",
      suggestedCategory: "Shopping",
    });
    expect(decision.category).toBeUndefined();
    expect(decision.reasoning).toContain("Already filed as Groceries.");
  });

  it("is approved when the model agrees", async () => {
    expect(
      await categorizeTransaction(rent, {
        categories: CATEGORIES,
        llmCategorizer: answering("groceries"),
      }),
    ).toMatchObject({ status: "auto_approved" });
  });

  it("does not file a purchase in a brokerage account as spending", async () => {
    const { category: _c, categoryId: _i, categoryType: _t, ...row } = rent;
    expect(
      await categorizeTransaction(
        { ...row, holdsInvestments: true },
        { categories: CATEGORIES, memory },
      ),
    ).toMatchObject({ status: "review", suggestedCategory: "Shopping" });
  });
});
